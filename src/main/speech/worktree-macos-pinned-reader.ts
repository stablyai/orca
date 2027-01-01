import type { FileHandle } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'

const BINARY_PROBE_BYTES = 8 * 1024
const MACOS_READER_TIMEOUT_MS = 2_000

// macOS kernel constants: O_RDONLY=0, O_NONBLOCK=0x4, O_NOFOLLOW=0x100, O_DIRECTORY=0x100000, F_GETPATH=50.
// Uses fchdir(dirfd) + O_DIRECTORY|O_NOFOLLOW per component so repeated directory swaps cannot escape root.
const MACOS_ROOT_PINNED_READ_SCRIPT = `
use strict;
use warnings;
binmode(STDIN);
binmode(STDOUT);
my ($root_path, $max_bytes) = @ARGV;
my $O_DIR = 0x100000 | 0x100;
my $O_FILE = 0x100 | 0x4;
sysopen(my $root_fh, $root_path, 0x100000) or exit 1;
local $/ = "\\0";
while (defined(my $rel = <STDIN>)) {
  chomp $rel;
  next if $rel eq "";
  my @segs = split("/", $rel);
  my $ok = chdir($root_fh);
  my $fh;
  if ($ok) {
    for my $i (0 .. $#segs - 1) {
      my $seg = $segs[$i];
      my $dh;
      if ($seg eq "" || $seg eq "." || $seg eq ".." || !sysopen($dh, $seg, $O_DIR) || !chdir($dh)) {
        close($dh) if $dh;
        $ok = 0;
        last;
      }
      close($dh);
    }
    if ($ok) {
      my $leaf = $segs[-1];
      if ($leaf eq "" || $leaf eq "." || $leaf eq ".." || !sysopen($fh, $leaf, $O_FILE)) {
        $ok = 0;
      }
    }
  }
  if ($ok && $fh && -f $fh) {
    my $p = "\\0" x 4096;
    if (fcntl($fh, 50, $p)) {
      $p =~ s/\\0.*//s;
      my $buf = "";
      my $n = sysread($fh, $buf, $max_bytes);
      close($fh);
      if (defined $n) {
        print "OK\\0", $p, "\\0", length($buf), "\\0", $buf;
        next;
      }
    } else {
      close($fh);
    }
  } elsif ($fh) {
    close($fh);
  }
  print "ERR\\0";
}
`

function parseBatchOutput(
  stdoutBytes: Buffer,
  expectedCount: number,
  maxBytes: number,
  isContainedPath: (fdRealPath: string | null) => boolean
): (string | null)[] {
  const results: (string | null)[] = []
  let offset = 0
  while (results.length < expectedCount && offset < stdoutBytes.length) {
    const tagEnd = stdoutBytes.indexOf(0, offset)
    if (tagEnd === -1) {
      return Array.from({ length: expectedCount }, () => null)
    }
    const tag = stdoutBytes.subarray(offset, tagEnd).toString('utf8')
    offset = tagEnd + 1
    if (tag === 'ERR') {
      results.push(null)
      continue
    }
    if (tag !== 'OK') {
      return Array.from({ length: expectedCount }, () => null)
    }
    const pathEnd = stdoutBytes.indexOf(0, offset)
    if (pathEnd === -1) {
      return Array.from({ length: expectedCount }, () => null)
    }
    const fdPath = stdoutBytes.subarray(offset, pathEnd).toString('utf8')
    offset = pathEnd + 1
    const lenEnd = stdoutBytes.indexOf(0, offset)
    if (lenEnd === -1) {
      return Array.from({ length: expectedCount }, () => null)
    }
    const lenText = stdoutBytes.subarray(offset, lenEnd).toString('utf8')
    if (!/^\d+$/.test(lenText)) {
      return Array.from({ length: expectedCount }, () => null)
    }
    const byteLen = Number(lenText)
    offset = lenEnd + 1
    if (
      !Number.isSafeInteger(byteLen) ||
      byteLen > maxBytes ||
      offset + byteLen > stdoutBytes.length
    ) {
      return Array.from({ length: expectedCount }, () => null)
    }
    const payload = stdoutBytes.subarray(offset, offset + byteLen)
    offset += byteLen
    const probeLen = Math.min(payload.length, BINARY_PROBE_BYTES)
    if (!isContainedPath(fdPath) || payload.subarray(0, probeLen).includes(0)) {
      results.push(null)
    } else {
      results.push(payload.toString('utf8'))
    }
  }
  if (results.length !== expectedCount || offset !== stdoutBytes.length) {
    return Array.from({ length: expectedCount }, () => null)
  }
  return results
}

/**
 * Reads a batch of relative paths on macOS strictly pinned to `worktreeRootRealPath` via
 * `fchdir` + per-component `O_DIRECTORY | O_NOFOLLOW` + leaf `O_NOFOLLOW` + `F_GETPATH`.
 */
export async function readMacOsRootPinnedBatch(
  worktreeRootRealPath: string,
  relativeSegmentLists: readonly (readonly string[])[],
  maxBytes: number,
  isContainedPath: (fdRealPath: string | null) => boolean,
  signal?: AbortSignal
): Promise<(string | null)[]> {
  if (relativeSegmentLists.length === 0 || signal?.aborted) {
    return relativeSegmentLists.map(() => null)
  }
  try {
    const input = `${relativeSegmentLists.map((segments) => segments.join('/')).join('\0')}\0`
    const result = await runProcess({
      program: '/usr/bin/perl',
      args: ['-e', MACOS_ROOT_PINNED_READ_SCRIPT, worktreeRootRealPath, String(maxBytes)],
      input,
      captureStdoutAsBytes: true,
      timeoutMs: MACOS_READER_TIMEOUT_MS,
      maxOutputBytes: relativeSegmentLists.length * (maxBytes + 4200) + 4096,
      signal
    })
    if (result.timedOut || result.code !== 0 || result.signal || !result.stdoutBytes) {
      return relativeSegmentLists.map(() => null)
    }
    return parseBatchOutput(
      result.stdoutBytes,
      relativeSegmentLists.length,
      maxBytes,
      isContainedPath
    )
  } catch {
    return relativeSegmentLists.map(() => null)
  }
}

/** Resolves open macOS descriptor paths via `lsof` (used when custom `fsOps` injects handles). */
export async function resolveMacOsHandlePathsViaLsof(
  handles: readonly FileHandle[],
  signal?: AbortSignal
): Promise<(string | null)[]> {
  if (handles.length === 0 || signal?.aborted) {
    return handles.map(() => null)
  }
  try {
    const fdList = handles.map((handle) => String(handle.fd)).join(',')
    const result = await runProcess({
      program: '/usr/sbin/lsof',
      args: ['-n', '-P', '-a', '-p', String(process.pid), '-d', fdList, '-F', 'fn'],
      timeoutMs: MACOS_READER_TIMEOUT_MS,
      maxOutputBytes: handles.length * 4096 + 4096,
      signal
    })
    if (result.timedOut || result.code !== 0 || result.signal) {
      return handles.map(() => null)
    }
    const pathByFd = new Map<number, string>()
    let currentFd: number | null = null
    for (const line of result.stdout.split('\n')) {
      if (line.startsWith('f')) {
        const parsed = Number(line.slice(1))
        currentFd = Number.isInteger(parsed) ? parsed : null
      } else if (line.startsWith('n') && currentFd !== null) {
        const fdPath = line.slice(1)
        if (fdPath) {
          pathByFd.set(currentFd, fdPath)
        }
        currentFd = null
      }
    }
    return handles.map((handle) => pathByFd.get(handle.fd) ?? null)
  } catch {
    return handles.map(() => null)
  }
}
