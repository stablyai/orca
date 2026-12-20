import { atom, Badge, Button, plugin, read, Row, set } from 'orca'

const POLL_MS = 2000

type Organisations = { names: string[]; active: string; sample: boolean }

const orgs = atom<Organisations | null>(null)

let hosted = false

/** The hub draws one pill for every tab; returns it and leaves the tabs' own empty. */
export function hostOrgSwitcher(): typeof OrgPill {
  poll()
  hosted = true
  return OrgPill
}

/** Call from `setup`. */
export function watchOrgSwitcher(): void {
  if (!hosted) {
    poll()
  }
}

function poll(): void {
  async function check(): Promise<void> {
    // A silent worker changes nothing; the panel's own requests report it.
    set(orgs, await plugin.request('organisations', null).catch(() => read(orgs)))
  }
  void check()
  setInterval(() => void check(), POLL_MS)
}

async function switchTo(name: string): Promise<void> {
  set(orgs, await plugin.request('switch-organisation', { name }).catch(() => read(orgs)))
}

export function OrgSwitcher() {
  return hosted ? null : <OrgPill />
}

function OrgPill() {
  const current = read(orgs)
  if (current?.sample) {
    return (
      <Row>
        <Badge>Sample data</Badge>
      </Row>
    )
  }
  return current?.names?.length ? (
    <Row gap="xs" wrap>
      {current.names.map((name) =>
        name === current.active ? (
          <Badge key={name}>{name}</Badge>
        ) : (
          <Button key={name} size="sm" variant="outline" onPress={() => void switchTo(name)}>
            {name}
          </Button>
        )
      )}
    </Row>
  ) : null
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    organisations: { input: null; output: Organisations }
    'switch-organisation': { input: { name: string }; output: Organisations }
  }
}
