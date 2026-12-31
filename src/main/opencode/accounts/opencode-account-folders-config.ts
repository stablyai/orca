import { join, resolve } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import { readEnvironmentVariable as readEnv } from '#shared/shell/launch/environment-overlay'
import { writeOverlayOpenCodePluginAtomically } from '#shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { readOpenCodeFile } from '#shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'

export const OPENCODE_FOLDERS_ENV = 'ORCA_OPENCODE_ACCOUNT_FOLDERS'
const FOLDER = 'opencode-account-folders'
const SERVER_JS = `import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const ENV = "ORCA_OPENCODE_ACCOUNT_FOLDERS", WIN = process.platform === "win32";
const norm = (p) => { try { p = realpathSync(p); } catch { p = resolve(p); } return WIN ? p.toLowerCase() : p; };
const OWN = norm(fileURLToPath(new URL("../opencode.json", import.meta.url)));
const key = (e, k) => (!WIN || k in e ? k : Object.keys(e).find((n) => n.toUpperCase() === k) ?? k);
const read = (e) => { try { const f = JSON.parse(e[key(e, ENV)] || "null"); return typeof f?.accountDataHome === "string" && typeof f?.accountStateHome === "string" ? f : null; } catch { return null; } };
const set = (e, k, from, to) => { const n = key(e, k); if (e[n] === from) { if (typeof to === "string") e[n] = to; else delete e[n]; } };
const restoreXdg = (e, f) => { set(e, "XDG_DATA_HOME", f.accountDataHome, f.userDataHome); set(e, "XDG_STATE_HOME", f.accountStateHome, f.userStateHome); };
const init = read(process.env); if (init) restoreXdg(process.env, init);
export default {
  id: "orca-opencode-account-folders",
  setup: async (ctx) => {
    let reg;
    try { reg = await ctx?.shell?.hook?.("create.before", (ev) => {
      const e = ev?.env, f = e && read(e); if (!f) return;
      restoreXdg(e, f); set(e, "OPENCODE_DB", "opencode.db", f.userDb);
      const c = key(e, "OPENCODE_CONFIG"); if (typeof e[c] === "string" && norm(e[c]) === OWN) delete e[c];
      delete e[key(e, ENV)];
    }); } catch {}
    return async () => { try { await reg?.dispose?.(); } catch {} };
  },
};
`

const appDir = () => (hasAppEnvironment() ? getAppEnvironment().getPath('userData') : null)
const norm = (p: string, os: NodeJS.Platform) =>
  os === 'win32' ? resolve(p).toLowerCase() : resolve(p)
const ownFile = (dir: string) => join(dir, FOLDER, 'opencode.json')
const isOwn = (p?: string, dir = appDir(), os = process.platform) =>
  Boolean(p && dir && norm(p, os) === norm(ownFile(dir), os))
export const userOpenCodeConfig = (p?: string, base?: string, os = process.platform) =>
  p && !isOwn(base ? resolve(base, p) : p, undefined, os) ? p : undefined

export function scrubOpenCodeFoldersAcp(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv,
  dir: string | null,
  removed: string[]
): boolean {
  let active = false
  try {
    const f = JSON.parse(readEnv(env, OPENCODE_FOLDERS_ENV) ?? 'null')
    active =
      typeof f?.accountDataHome === 'string' &&
      readEnv(env, 'XDG_DATA_HOME') === f.accountDataHome &&
      readEnv(env, 'XDG_STATE_HOME') === f.accountStateHome
  } catch {}
  if (!active && isOwn(env.OPENCODE_CONFIG ?? inherited.OPENCODE_CONFIG, dir)) {
    delete env.OPENCODE_CONFIG
    removed.push('OPENCODE_CONFIG')
  }
  return active
}

export function stripOpenCodeFolders(env: Record<string, string | undefined>, dir = appDir()) {
  deleteEnvKeys(env, [OPENCODE_FOLDERS_ENV])
  if (isOwn(readEnv(env, 'OPENCODE_CONFIG'), dir)) {
    deleteEnvKeys(env, ['OPENCODE_CONFIG'])
  }
}

export const ownOpenCodeFolderDeletes = (env: Record<string, string> | undefined, dir: string) => [
  ...(env?.[OPENCODE_FOLDERS_ENV] === undefined ? [OPENCODE_FOLDERS_ENV] : []),
  ...(env?.OPENCODE_CONFIG === undefined && isOwn(process.env.OPENCODE_CONFIG, dir)
    ? ['OPENCODE_CONFIG']
    : [])
]

export function applyOpenCodeFolders(
  env: Record<string, string>,
  selected: Readonly<Record<string, string>>,
  base: Readonly<Record<string, string | undefined>>,
  inherited: NodeJS.ProcessEnv
) {
  const dir = appDir()
  const cfg =
    readEnv(env, 'OPENCODE_CONFIG')?.trim() || readEnv(inherited, 'OPENCODE_CONFIG')?.trim()
  if (!dir || !selected.XDG_DATA_HOME || !selected.XDG_STATE_HOME || (cfg && !isOwn(cfg, dir))) {
    return
  }
  const file = ownFile(dir)
  const plugin = join(dir, FOLDER, 'plugin')
  const write = (path: string, body: string) => {
    if (readOpenCodeFile(path) !== body) {
      writeOverlayOpenCodePluginAtomically(path, body)
    }
  }
  write(file, '{"plugins":["./plugin"]}\n')
  write(
    join(plugin, 'package.json'),
    '{"name":"orca-opencode-account-folders","type":"module","exports":{"./server":"./server.js"}}\n'
  )
  write(join(plugin, 'server.js'), SERVER_JS)
  env.OPENCODE_CONFIG = file
  env[OPENCODE_FOLDERS_ENV] = JSON.stringify({
    userDataHome: base.XDG_DATA_HOME ?? null,
    userStateHome: base.XDG_STATE_HOME ?? null,
    accountDataHome: selected.XDG_DATA_HOME,
    accountStateHome: selected.XDG_STATE_HOME,
    userDb: base.OPENCODE_DB ?? null
  })
}
