type Env = Readonly<Record<string, string | undefined>>

const ENTRY = /^GIT_CONFIG_(KEY|VALUE)_(\d+)$/

/** The numbered GIT_CONFIG_KEY_n/VALUE_n entries of an env, in order. */
function configEntries(env: Env): [string, string][] {
  const count = Number(env.GIT_CONFIG_COUNT ?? 0) || 0
  const entries: [string, string][] = []
  for (let i = 0; i < count; i++) {
    const key = env[`GIT_CONFIG_KEY_${i}`]
    const value = env[`GIT_CONFIG_VALUE_${i}`]
    if (key !== undefined && value !== undefined) {
      entries.push([key, value])
    }
  }
  return entries
}

/**
 * Two launch envs merged, `over` winning plain variables; their git config entries
 * (GIT_CONFIG_COUNT and the numbered KEY/VALUE pairs) are concatenated and renumbered instead, so
 * neither side's entries are lost (e.g. a gateway's URL rewrites and an attached agent's hooks).
 */
export function mergeLaunchEnv(base: Env, over: Env): Record<string, string> {
  const plain = (env: Env) =>
    Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined && entry[0] !== 'GIT_CONFIG_COUNT' && !ENTRY.test(entry[0])
      )
    )
  const entries = [...configEntries(base), ...configEntries(over)]
  const config: Record<string, string> = {}
  entries.forEach(([key, value], i) => {
    config[`GIT_CONFIG_KEY_${i}`] = key
    config[`GIT_CONFIG_VALUE_${i}`] = value
  })
  return {
    ...plain(base),
    ...plain(over),
    ...(entries.length > 0 ? { GIT_CONFIG_COUNT: String(entries.length), ...config } : {})
  }
}
