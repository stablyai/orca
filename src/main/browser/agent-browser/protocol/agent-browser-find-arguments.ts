/** An element's role and name, written as in a snapshot: `button "Save"`. */
const NAMED_ROLE = /^(\S+) "(.+)"$/s

export function agentBrowserFindArguments({
  locator,
  value,
  action,
  text
}: {
  locator: string
  value: string
  action: string
  text?: string
}): string[] {
  const [, role = value, name] = (locator === 'role' && NAMED_ROLE.exec(value)) || []
  return [
    'find',
    locator,
    role,
    action,
    ...(text === undefined ? [] : [text]),
    // Without --exact, "Save" would also take a "Save as…" that comes first.
    ...(name ? ['--name', name, '--exact'] : [])
  ]
}
