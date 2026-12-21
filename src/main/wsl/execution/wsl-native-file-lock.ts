import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { probeLinuxLibc } from '../../node-runtime/linux-libc-probe'
import { getOrcadTemplateCandidates } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  isStandaloneBunTemplateManifest,
  OrcadTemplateManifestSchema,
  resolveManifestTarget
} from '../../orcad/artifact-slots/orcad-template-manifest'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../../worker-threads/worker-thread-entry-path'
import type { WslRuntimeCommand } from './wsl-pinned-runtime'

export type WslLinuxTarget =
  | 'linux-x64-glibc'
  | 'linux-arm64-glibc'
  | 'linux-x64-musl'
  | 'linux-arm64-musl'
export type ResolvedWslFileLockBinary = {
  path: string
  sha256: string
  source: 'env' | 'orcad-template' | 'orcad-prebuilds'
}
export type ResolveWslFileLockOptions = {
  templateCandidates?: readonly string[]
  prebuildsCandidates?: readonly string[]
  envOverride?: string
}
const SHA256_RE = /^[a-f0-9]{64}$/u
const hashReg = (p: string): Promise<string | null> =>
  lstat(p)
    .then((i) => (i.isFile() && !i.isSymbolicLink() ? readFile(p) : null))
    .then((b) => (b ? createHash('sha256').update(b).digest('hex') : null))
    .catch(() => null)
const readJson = (p: string): Promise<unknown> =>
  readFile(p, 'utf8')
    .then((s): unknown => JSON.parse(s))
    .catch(() => null)
const dig = (obj: unknown, ...ks: string[]): unknown =>
  ks.reduce<unknown>(
    (v, k) => (v && typeof v === 'object' && Object.hasOwn(v, k) ? Reflect.get(v, k) : undefined),
    obj
  )

export async function resolveWslNativeFileLockHostBinary(
  target: WslLinuxTarget,
  opts: ResolveWslFileLockOptions = {}
): Promise<ResolvedWslFileLockBinary | null> {
  const env = opts.envOverride ?? process.env.ORCA_WSL_FILE_LOCK_BIN
  if (env) {
    const sha256 = isAbsolute(env) ? await hashReg(env) : null
    return sha256 ? { path: env, sha256, source: 'env' } : null
  }
  const layout = currentWorkerEntryLayout(__dirname)
  const root = layout.isPackaged ? null : resolveDevCheckoutRoot(layout)
  const fb = [
    process.env.ORCA_ORCAD_TEMPLATE_PATH,
    process.resourcesPath && join(process.resourcesPath, 'orcad-template'),
    root && join(root, 'out/orcad-template'),
    root && join(root, 'resources/orcad-template')
  ].filter((v): v is string => Boolean(v))
  const tpls =
    opts.templateCandidates ??
    (hasAppEnvironment() ? getOrcadTemplateCandidates() : [...new Set(fb)])
  for (const dir of tpls) {
    const parsed = OrcadTemplateManifestSchema.safeParse(
      await readJson(join(dir, ORCAD_TEMPLATE_MANIFEST_FILENAME))
    )
    if (!parsed.success) {
      continue
    }
    const res = resolveManifestTarget(parsed.data, target)
    const rel = isStandaloneBunTemplateManifest(parsed.data)
      ? 'bin/journal-file-lock'
      : 'node_modules/node-pty/build/Release/journal-file-lock'
    const want = dig(parsed.data.targets, res, 'files', rel)
    if (typeof want !== 'string') {
      continue
    }
    const path = join(dir, ORCAD_TEMPLATE_TARGETS_DIR, res, ...rel.split('/'))
    return (await hashReg(path)) === want ? { path, sha256: want, source: 'orcad-template' } : null
  }
  for (const dir of opts.prebuildsCandidates ?? (root ? [join(root, 'out/orcad-prebuilds')] : [])) {
    const manifest = await readJson(join(dir, 'manifest.json'))
    const want = dig(manifest, 'slots', target, 'files', 'journal-file-lock')
    const path = join(dir, target, 'journal-file-lock')
    if (typeof want === 'string' && SHA256_RE.test(want) && (await hashReg(path)) === want) {
      return { path, sha256: want, source: 'orcad-prebuilds' }
    }
  }
  return null
}

const STAGE_SCRIPT = `set -eu; umask 077; src="$1"; dest="$2"; want="$3"; dir="\${dest%/*}"
hash_file() { if command -v sha256sum >/dev/null 2>&1; then out="$(sha256sum -- "$1")" || return 1; elif command -v shasum >/dev/null 2>&1; then out="$(shasum -a 256 -- "$1")" || return 1; else return 1; fi; printf %s "\${out%%[[:space:]]*}"; }
bad_dest() { [ -L "$1" ] || { [ -e "$1" ] && [ ! -f "$1" ]; }; }; verify() { [ -f "$1" ] && [ ! -L "$1" ] && [ -x "$1" ] && got="$(hash_file "$1")" && [ -n "$got" ] && [ "$got" = "$2" ]; }
(command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1) || exit 1; if [ -L "$dir" ] || { [ -e "$dir" ] && [ ! -d "$dir" ]; } || bad_dest "$dest"; then exit 1; fi; if [ -f "$dest" ] && [ ! -L "$dest" ]; then got="$(hash_file "$dest")" || exit 1; if [ -x "$dest" ] && [ -n "$got" ] && [ "$got" = "$want" ]; then printf ok; exit 0; fi; fi; mkdir -p -- "$dir"; if [ -L "$dir" ] || [ ! -d "$dir" ]; then exit 1; fi; chmod 0700 -- "$dir"; tmp="$(mktemp "$dir/.stage.XXXXXX")"; trap 'rm -f -- "$tmp"' EXIT; cp -- "$src" "$tmp"; chmod 0700 -- "$tmp"; verify "$tmp" "$want"; if bad_dest "$dest"; then exit 1; fi; (mv -fT -- "$tmp" "$dest" 2>/dev/null || { ! bad_dest "$dest" && mv -f -- "$tmp" "$dest"; }); verify "$dest" "$want"; printf ok`

export async function ensureWslNativeFileLock(
  run: WslRuntimeCommand,
  opts: ResolveWslFileLockOptions = {}
): Promise<string | null> {
  const arch = await run({ program: 'uname', args: ['-m'], loginPath: 'none' })
  const probed =
    arch === 'x86_64' || arch === 'aarch64' || arch === 'arm64'
      ? await probeLinuxLibc((s) => run({ script: s, loginPath: 'none' })).catch(() => null)
      : null
  const home = probed ? await run({ script: 'printf %s "$HOME"', loginPath: 'none' }) : ''
  const target: WslLinuxTarget | null =
    probed && home.startsWith('/')
      ? `linux-${arch === 'x86_64' ? 'x64' : 'arm64'}-${probed.libc}`
      : null
  const bin = target ? await resolveWslNativeFileLockHostBinary(target, opts) : null
  if (!bin) {
    return null
  }
  const src = await run({ program: 'wslpath', args: ['-a', '-u', bin.path], loginPath: 'none' })
  const dest = `${home}/.cache/orca/native-tools/journal-file-lock-${bin.sha256.slice(0, 16)}/journal-file-lock`
  const staged = await run(
    { script: STAGE_SCRIPT, args: [src, dest, bin.sha256], loginPath: 'none' },
    30_000
  )
  return staged === 'ok' ? dest : null
}
