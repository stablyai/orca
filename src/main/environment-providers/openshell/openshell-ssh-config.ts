export type OpenShellSshConfig = {
  alias: string
  user: string
  proxyCommand: string
}

/** Reads the `Host` block `openshell sandbox ssh-config` prints; null when a field is missing. */
export function parseOpenShellSshConfig(text: string): OpenShellSshConfig | null {
  const values = new Map<string, string>()
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*(\S+)\s+(.+?)\s*$/.exec(raw)
    const key = match?.[1]?.toLowerCase()
    if (key && match?.[2] && !values.has(key)) {
      values.set(key, match[2])
    }
  }
  const alias = values.get('host')
  const proxyCommand = values.get('proxycommand')
  if (!alias || !proxyCommand || /\s/.test(alias)) {
    return null
  }
  return { alias, user: values.get('user') ?? 'sandbox', proxyCommand }
}
