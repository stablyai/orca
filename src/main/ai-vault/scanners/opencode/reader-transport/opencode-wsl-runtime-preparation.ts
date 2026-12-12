import { randomBytes } from 'node:crypto'
import { access } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { ANTIGRAVITY_USAGE_ROOTS } from '../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import type { ServerTarget } from '../../../../../shared/node-runtime/node-runtime-pin'
import { OPENCODE_SQLITE_READER_FILENAME } from '../../../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { NODE_SQLITE_READER_API_SOURCE } from '../../../../sqlite/node-sqlite-reader-api'
import { relayBundleCandidates } from '../../../../wsl/execution/relay-bundle-paths'
import { materializeNodeRuntimeArchive } from '../../../../node-runtime/pinned-runtime-materializer'
import { probeLinuxLibc } from '../../../../node-runtime/linux-libc-probe'
import {
  installNodeRuntimeFromHostArchiveCommand,
  nodeRuntimeStoreDir,
  posixNodeRuntimeExecutable,
  probeRemoteNodeRuntimeCommand
} from '../../../../managed-server/install/orcad-remote-node-runtime'
import { REMOTE_NODE_RUNTIME_READY } from '../../../../managed-server/install/orcad-remote-node-runtime-report'
import { getRemoteHostPlatform } from '../../../../ssh/remote-host/ssh-remote-platform'
import { runWslProcess, type WslSpec } from '../../../../wsl/execution/wsl-runner'
import { describeWslProcessFailure } from '../../../../wsl/execution/wsl-process-failure'
import { admitWslTranscriptPath } from '../../../../native-chat/transcript-filesystem/wsl-transcript-running-admission'
import { AI_VAULT_SCAN_ISSUE_COPY } from '../../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import type { OpenCodeWslRuntime } from './session-scanner-opencode-wsl-runtime'

type WslPreparationEntry = {
  value: OpenCodeWslRuntime
  expires: number
  extraPaths: Set<string>
  inFlight: Promise<void> | null
  pendingExtraPaths: Set<string> | null
}

const preparation = new Map<string, WslPreparationEntry>()
const downloads = new Map<ServerTarget, Promise<string>>()
const PREPARATION_TIMEOUT_MS = 180_000
const SQLITE_PROBE = `const sqlite=require('node:sqlite');if(!(${NODE_SQLITE_READER_API_SOURCE})(sqlite))throw Error('SQLite reader API missing');const db=new sqlite.DatabaseSync(':memory:');db.prepare('SELECT 1').get();db.close();process.stdout.write(process.execPath)`

async function startPreparation(
  key: string,
  distro: string,
  entry: WslPreparationEntry
): Promise<void> {
  for (;;) {
    const runtime = await prepare(distro, [...entry.extraPaths]).catch(
      (error: unknown): OpenCodeWslRuntime => ({
        distro,
        error: error instanceof Error ? error.message : String(error)
      })
    )
    if (preparation.get(key) !== entry) {
      return
    }
    if (!runtime.executable && entry.pendingExtraPaths?.size) {
      for (const path of entry.pendingExtraPaths) {
        entry.extraPaths.add(path)
      }
      entry.pendingExtraPaths = null
      continue
    }
    entry.inFlight = null
    entry.pendingExtraPaths = null
    entry.value = runtime
    entry.expires = Date.now() + (runtime.executable ? 10 * 60_000 : 30_000)
    return
  }
}

/** Prepare running distros without letting a slow first install block local history. */
export async function prepareOpenCodeWslReaders(
  roots: readonly string[],
  extraDatabasePaths: readonly string[] = [],
  {
    waitForReady = false,
    reportPending = false,
    signal
  }: {
    waitForReady?: boolean
    reportPending?: boolean
    signal?: AbortSignal
  } = {}
): Promise<OpenCodeWslRuntime[]> {
  if (process.platform !== 'win32') {
    return []
  }
  const distros = new Map<string, string>()
  for (const root of roots) {
    const distro = parseWslUncPath(root)?.distro
    if (distro) {
      distros.set(distro.toLowerCase(), distro)
    }
  }
  for (const [key, entry] of preparation) {
    if (!distros.has(key) && Number.isFinite(entry.expires)) {
      preparation.delete(key)
    }
  }
  const now = Date.now()
  let extraPathsByDistro: Map<string, string[]> | null = null
  const extraPathsForDistro = (key: string): string[] => {
    if (!extraPathsByDistro) {
      extraPathsByDistro = new Map()
      for (const path of extraDatabasePaths) {
        const wsl = parseWslUncPath(path)
        if (!wsl) {
          continue
        }
        const distroKey = wsl.distro.toLowerCase()
        const list = extraPathsByDistro.get(distroKey) ?? []
        list.push(wsl.linuxPath)
        extraPathsByDistro.set(distroKey, list)
      }
    }
    return extraPathsByDistro.get(key) ?? []
  }

  const entries = [...distros].map(([key, distro]) => {
    const previous = preparation.get(key)
    const previousActive = previous !== undefined && previous.expires > now
    // Fast path: a valid ready executable needs no extra path parsing.
    if (previousActive && previous.value.executable) {
      return previous
    }
    const extraGuestPaths = extraPathsForDistro(key)
    if (previousActive && previous.inFlight) {
      for (const path of extraGuestPaths) {
        if (!previous.extraPaths.has(path)) {
          previous.pendingExtraPaths ??= new Set()
          previous.pendingExtraPaths.add(path)
        }
      }
      return previous
    }
    if (previousActive && extraGuestPaths.every((path) => previous.extraPaths.has(path))) {
      return previous
    }
    const mergedExtraPaths = new Set([
      ...(previousActive ? previous.extraPaths : []),
      ...extraGuestPaths
    ])
    const entry: WslPreparationEntry = {
      expires: Number.POSITIVE_INFINITY,
      extraPaths: mergedExtraPaths,
      inFlight: null,
      pendingExtraPaths: null,
      value: previous?.value.executable
        ? previous.value
        : {
            distro,
            error: AI_VAULT_SCAN_ISSUE_COPY.openCodeWslReaderPreparing
          }
    }
    preparation.set(key, entry)
    entry.inFlight = startPreparation(key, distro, entry)
    return entry
  })
  if (waitForReady) {
    await waitForPromiseWithSignal(
      Promise.all(entries.map((entry) => entry.inFlight).filter((task) => task !== null)),
      signal
    )
  }
  // A refresh can be in flight while the previous executable is still usable.
  return entries.map((entry) =>
    reportPending && entry.inFlight ? { ...entry.value, pending: true } : entry.value
  )
}

async function prepare(
  distro: string,
  extraGuestPaths: readonly string[]
): Promise<OpenCodeWslRuntime> {
  const deadline = Date.now() + PREPARATION_TIMEOUT_MS
  const signal = AbortSignal.timeout(PREPARATION_TIMEOUT_MS)
  const run = async (spec: WslSpec, timeoutMs = 15_000): Promise<string> => {
    signal.throwIfAborted()
    // Each `--exec` would boot a distro that stopped since the roots were listed.
    await waitForPromiseWithSignal(admitWslTranscriptPath(toWindowsWslUncPath('/', distro)), signal)
    signal.throwIfAborted()
    const result = await runWslProcess({
      ...spec,
      distro,
      timeoutMs: Math.max(1, Math.min(timeoutMs, deadline - Date.now())),
      maxOutputBytes: 16 * 1024
    })
    if (result.code !== 0 || result.timedOut) {
      throw new Error(`WSL SQLite reader setup failed: ${describeWslProcessFailure(result)}`)
    }
    return result.stdout.trim()
  }
  const app = getAppEnvironment()
  let reader: string | undefined
  for (const directory of relayBundleCandidates('wsl', app.getAppPath())) {
    const candidate = join(directory, OPENCODE_SQLITE_READER_FILENAME)
    if (
      await access(candidate).then(
        () => true,
        () => false
      )
    ) {
      reader = candidate
      break
    }
  }
  if (!reader) {
    throw new Error('The bundled WSL SQLite reader is missing. Reinstall Orca to repair it.')
  }
  const hasDatabase = await run({
    script: [
      'for home in "$@"; do',
      '  case "$home" in */.gemini) ;; *) continue ;; esac',
      `  for root in ${ANTIGRAVITY_USAGE_ROOTS.map((name) => `"$home"/${name}`).join(' ')} "$home"/sessions/*; do`,
      '    [ -d "$root" ] && [ ! -L "$root" ] || continue',
      '    for db in "$root"/conversations/*.db "$root"/conversation_summaries.db; do',
      '      if [ -f "$db" ] && [ ! -L "$db" ]; then printf present; exit 0; fi',
      '    done',
      '  done',
      'done',
      'for db in "$@"; do if [ -f "$db" ]; then case "$db" in */conversation_summaries.db) brain="${db%/*}/brain"; if [ -d "$brain" ] && [ -n "$(cd "$brain" 2>/dev/null && find . -maxdepth 6 \\( -path "./*/*" ! -path "./*/.system_generated" ! -path "./*/.system_generated/*" -prune \\) -o \\( -path "./*/.system_generated/*" ! -path "./*/.system_generated/logs" ! -path "./*/.system_generated/logs/*" -prune \\) -o \\( -path "./*/.system_generated/logs/*" -type d ! -path "./*/.system_generated/logs/chunks" ! -path "./*/.system_generated/logs/chunks/*" -prune \\) -o \\( -path "./*/.system_generated/logs/chunks/*" -type d ! -path "./*/.system_generated/logs/chunks/transcript" ! -path "./*/.system_generated/logs/chunks/transcript/*" ! -path "./*/.system_generated/logs/chunks/transcript_full" ! -path "./*/.system_generated/logs/chunks/transcript_full/*" -prune \\) -o \\( -type f \\( -path "./*/.system_generated/logs/transcript.jsonl" -o -path "./*/.system_generated/logs/transcript_full.jsonl" -o \\( \\( -path "./*/.system_generated/logs/chunks/transcript/*" -o -path "./*/.system_generated/logs/chunks/transcript_full/*" \\) -iname "?*.jsonl" \\) \\) -print -quit \\) 2>/dev/null)" ]; then printf present; exit 0; fi ;; *) printf present; exit 0 ;; esac; fi; done',
      'data="${XDG_DATA_HOME:-$HOME/.local/share}/opencode"',
      'if [ -f "$HOME/.zcode/cli/db/db.sqlite" ] || [ -f "$HOME/.local/share/devin/cli/sessions.db" ]; then printf present; exit 0; fi',
      // Hermes scans the distro's ~/.hermes root and its named profiles.
      'for db in "$HOME/.hermes/state.db" "$HOME"/.hermes/profiles/*/state.db; do if [ -f "$db" ]; then printf present; exit 0; fi; done',
      // WSL discovery still enumerates the default data root independently of guest overrides.
      'for db in "$HOME/.local/share/opencode"/opencode.db "$HOME/.local/share/opencode"/opencode-*.db; do if [ -f "$db" ]; then printf present; exit 0; fi; done',
      'case "${OPENCODE_DB-}" in',
      '  :memory:) exit 0 ;;',
      '  /*) [ ! -f "$OPENCODE_DB" ] || printf present ;;',
      '  "") for db in "$data"/opencode*.db; do if [ -f "$db" ]; then printf present; break; fi; done ;;',
      '  *) [ ! -f "$data/$OPENCODE_DB" ] || printf present ;;',
      'esac'
    ].join('\n'),
    args: extraGuestPaths,
    loginPath: 'none'
  })
  if (hasDatabase !== 'present') {
    return {
      distro,
      error:
        'No OpenCode, ZCode, Hermes, Devin or Antigravity database is present in this WSL distro.'
    }
  }
  const readerPath = await run({
    program: 'wslpath',
    args: ['-a', '-u', reader],
    loginPath: 'none'
  })
  let executable: string | null = null
  try {
    executable = await run({ program: 'node', args: ['-e', SQLITE_PROBE], loginPath: 'preferred' })
  } catch {
    // Older guest Node remains supported; only the SQLite reader needs this runtime.
  }
  if (!executable?.startsWith('/')) {
    const arch = await run({ program: 'uname', args: ['-m'], loginPath: 'none' })
    if (arch !== 'x86_64' && arch !== 'aarch64' && arch !== 'arm64') {
      throw new Error(`Unsupported WSL SQLite reader architecture: ${arch}`)
    }
    const { libc } = await probeLinuxLibc((script) => run({ script, loginPath: 'none' }))
    const target = `linux-${arch === 'x86_64' ? 'x64' : 'arm64'}-${libc}` as const
    const home = await run({ script: 'printf %s "$HOME"', loginPath: 'none' })
    if (!home.startsWith('/')) {
      throw new Error('WSL did not provide an absolute home directory.')
    }
    // Reuse SSH runtime-store validation; leave legacy vault-sqlite Bun installations untouched.
    const host = getRemoteHostPlatform(arch === 'x86_64' ? 'linux-x64' : 'linux-arm64')
    const runtimeDir = nodeRuntimeStoreDir(host, `${home}/.cache/orca`, target)
    executable = posixNodeRuntimeExecutable(host, runtimeDir)
    const probe = await run({
      script: probeRemoteNodeRuntimeCommand(host, runtimeDir, target),
      loginPath: 'none'
    })
    if (probe !== REMOTE_NODE_RUNTIME_READY) {
      let download = downloads.get(target)
      if (!download) {
        download = materializeNodeRuntimeArchive(
          target,
          join(app.getPath('userData'), 'orcad-artifacts'),
          { signal: AbortSignal.timeout(PREPARATION_TIMEOUT_MS) }
        ).finally(() => downloads.delete(target))
        downloads.set(target, download)
      }
      const localArchive = await waitForPromiseWithSignal(download, signal)
      const source = await run({
        program: 'wslpath',
        args: ['-a', '-u', localArchive],
        loginPath: 'none'
      })
      const promoted = await run(
        {
          script: installNodeRuntimeFromHostArchiveCommand(host, {
            runtimeDir,
            archive: basename(localArchive),
            target,
            token: randomBytes(8).toString('hex')
          }),
          args: [source],
          loginPath: 'none'
        },
        120_000
      )
      if (promoted.split('\n').at(-1) !== REMOTE_NODE_RUNTIME_READY) {
        throw new Error('WSL did not verify the pinned Node runtime.')
      }
    }
  }
  return { distro, executable, readerPath }
}
