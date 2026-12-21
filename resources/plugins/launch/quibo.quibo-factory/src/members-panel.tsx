import {
  atom,
  Button,
  Callout,
  Card,
  Heading,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Text
} from 'orca'
import { watchOrganisation } from './org-switch'
import { isMembersView } from './plugin-reply'
import { SampleNotice } from './sample-notice'
import type { MemberChange, MemberRole, MembersView, MemberSummary } from './members-protocol'

const ROLES: MemberRole[] = ['owner', 'admin', 'member', 'viewer', 'cloud-runner']
const OPTIONS = ROLES.map((role) => ({ value: role, label: role }))

const view = atom<MembersView | null>(null)
const name = atom('')
const role = atom<MemberRole>('member')
const removing = atom<string | null>(null)
const failure = atom('')
const busy = atom(false)

async function attempt(run: () => Promise<void>): Promise<void> {
  if (read(busy)) {
    return
  }
  set(busy, true)
  try {
    await run()
  } catch {
    set(failure, 'The plugin worker did not answer')
  } finally {
    set(busy, false)
  }
}

async function load(): Promise<void> {
  const reply = await plugin.request('members', null)
  if (!isMembersView(reply)) {
    throw new Error('The plugin worker did not answer')
  }
  set(view, reply)
}

function refresh(): void {
  set(failure, '')
  set(removing, null)
  void attempt(load)
}

function save(change: MemberChange, done?: () => void): void {
  const organisation = read(view)?.organisation
  if (!organisation) {
    return
  }
  void attempt(async () => {
    set(removing, null)
    const { error } = await plugin.request('memberSave', { ...change, organisation })
    set(failure, error ?? '')
    if (!error) {
      done?.()
    }
    // Also reloads after a refusal so the role picker shows what the engine has.
    await load()
  })
}

export function setup(): void {
  watchOrganisation(() => {
    set(view, null)
    set(name, '')
    set(removing, null)
    set(failure, '')
    return load()
  })
  void attempt(load)
}

function memberCard(member: MemberSummary, sample?: boolean) {
  const confirming = read(removing) === member.id
  return (
    <Card key={member.id}>
      <Stack gap="xs">
        <Row wrap justify="between">
          <Text>{member.name}</Text>
          <Button
            variant="ghost"
            tone={confirming ? 'danger' : undefined}
            disabled={read(busy) || sample}
            onPress={() =>
              confirming ? save({ action: 'remove', id: member.id }) : set(removing, member.id)
            }
          >
            {confirming ? 'Confirm removal' : 'Remove'}
          </Button>
        </Row>
        <Select
          label={`Role of ${member.name}`}
          value={member.role}
          options={OPTIONS}
          disabled={read(busy) || sample}
          onChange={(next) => {
            const picked = ROLES.find((candidate) => candidate === next)
            if (picked) {
              save({ action: 'setRole', id: member.id, role: picked })
            }
          }}
        />
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const current = read(view)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Members</Heading>
        <Button variant="ghost" onPress={refresh}>
          Refresh
        </Button>
      </Row>
      <SampleNotice sample={current?.sample} error={current?.error} reload={load} />
      {read(failure) ? <Callout tone="danger">{read(failure)}</Callout> : null}
      {current?.error ? <Text tone="warning">{current.error}</Text> : null}
      {current && !current.organisation && !current.error ? (
        <Text muted>Set the engine URL and token file in the plugin settings.</Text>
      ) : null}
      {!current && !read(failure) ? <Text muted>Loading members…</Text> : null}
      {current?.members.map((member) => memberCard(member, current.sample))}
      {current?.organisation ? (
        <Card>
          <Stack gap="xs">
            <Heading>Add member</Heading>
            <Input label="Name" value={read(name)} onChange={(value) => set(name, value)} />
            <Select
              label="Role"
              value={read(role)}
              options={OPTIONS}
              onChange={(value) => set(role, ROLES.find((candidate) => candidate === value) ?? 'member')}
            />
            <Button
              disabled={read(busy) || current.sample || !read(name).trim()}
              onPress={() =>
                save({ action: 'add', name: read(name), role: read(role) }, () => set(name, ''))
              }
            >
              Add member
            </Button>
          </Stack>
        </Card>
      ) : null}
    </Stack>
  )
}
