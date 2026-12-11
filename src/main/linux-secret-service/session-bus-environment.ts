import { stat } from 'node:fs/promises'

// Chromium's `disabled:` and the `none:` marker name no usable bus, like an unset address.
const NO_SESSION_BUS_ADDRESSES = ['', 'autolaunch:', 'disabled:', 'none:']

async function isSocket(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isSocket(),
    () => false
  )
}

// Address escapes are bytes, so a multi-byte UTF-8 path decodes as a whole.
function unescapeAddressValue(value: string): string {
  // Split on escapes so unescaped runs (including emoji surrogate pairs) encode as whole strings.
  const parts = value
    .split(/(%[0-9a-fA-F]{2})/)
    .map((part) =>
      /^%[0-9a-fA-F]{2}$/.test(part)
        ? Buffer.from([Number.parseInt(part.slice(1), 16)])
        : Buffer.from(part, 'utf8')
    )
  return Buffer.concat(parts).toString('utf8')
}

/** Candidate unix sockets for the session bus, in address order; abstract sockets get Node's leading NUL. */
export async function sessionBusSocketPaths(
  env: NodeJS.ProcessEnv = process.env
): Promise<string[]> {
  const address = env.DBUS_SESSION_BUS_ADDRESS ?? ''
  const paths: string[] = []
  for (const entry of address.split(';')) {
    const [transport, params = ''] = entry.split(/:(.*)/s, 2)
    if (transport !== 'unix') {
      continue
    }
    const values = new Map(
      params.split(',').map((pair) => {
        const at = pair.indexOf('=')
        return [pair.slice(0, at), unescapeAddressValue(pair.slice(at + 1))] as const
      })
    )
    const path = values.get('path')
    if (path && (await isSocket(path))) {
      paths.push(path)
    }
    const abstract = values.get('abstract')
    if (abstract) {
      paths.push(`\0${abstract}`)
    }
  }
  if (NO_SESSION_BUS_ADDRESSES.includes(address)) {
    const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`
    const bus = `${runtimeDir}/bus`
    if (await isSocket(bus)) {
      paths.push(bus)
    }
  }
  return paths
}

/** Agent CLIs reach $XDG_RUNTIME_DIR/bus when the env names no bus; without it GLib tools would autolaunch a private bus. */
export async function secretServiceProcessEnvironment(): Promise<NodeJS.ProcessEnv> {
  // English stderr keeps callers' error matching locale-independent.
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' }
  const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`
  const bus = `${runtimeDir}/bus`
  if (
    NO_SESSION_BUS_ADDRESSES.includes(env.DBUS_SESSION_BUS_ADDRESS ?? '') &&
    (await stat(bus).then(
      () => true,
      () => false
    ))
  ) {
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${bus}`
  }
  return env
}
