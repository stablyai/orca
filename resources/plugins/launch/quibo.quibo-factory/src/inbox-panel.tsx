import {
  atom,
  Badge,
  Button,
  Heading,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Switch,
  Text
} from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { watchOrganisation } from './org-switch'
import { type Budget, BudgetBanner } from './budget-banner'
import { Compose } from './inbox-compose'
import type { Inbox } from './inbox-protocol'
import { startLiveReload } from './live-reload'
import { openThread, Threads } from './inbox-threads'
import { forgetTicketActions, watchTicketActions } from './worker-controls'
import { RouterStatus, watchRouter } from './router-status'
import { closeTicket, openTicketId, refreshTicket, TicketPage } from './ticket-detail'
import type { NeedsOmar } from './needs-omar-protocol'
import { NeedsOmarQueue } from './needs-omar-queue'
import { SampleNotice } from './sample-notice'
import { groupThreads } from './thread-grouping'
import { OutageBanner, watchOutage } from './outage-banner'
import { Outbox, watchOutbox } from './outbox-view'

const ALL = 'all'

const inbox = atom<Inbox | null>(null)
const recipient = atom(ALL)
const unreadOnly = atom(false)
const queue = atom<NeedsOmar | null>(null)
const queueOnly = atom(false)
const budget = atom<Budget | null>(null)

async function loadQueue(): Promise<void> {
  try {
    set(queue, await plugin.request('needs-omar', null))
  } catch {
    set(queue, { items: [], total: 0, warnings: ['The plugin worker did not answer'] })
  }
}

export const waitingCount = (): number => read(queue)?.total ?? 0

async function loadBudget(): Promise<void> {
  try {
    set(budget, await plugin.request('budget', null))
  } catch {
    // A warning that cannot be computed must not hide the mail.
    set(budget, null)
  }
}

async function load(): Promise<void> {
  void loadQueue()
  void loadBudget()
  void refreshTicket()
  try {
    set(inbox, await plugin.request('messages', null))
  } catch {
    set(inbox, { messages: [], error: 'The plugin worker did not answer' })
  }
}

export function setup(): void {
  watchOrgSwitcher()
  watchOrganisation(() => {
    closeTicket()
    forgetTicketActions()
    set(queue, null)
    return load()
  })
  watchOutage(load)
    watchOutbox(load)
  watchRouter()
  watchTicketActions(() => [openTicketId(), ...(read(queue)?.items ?? []).map((item) => item.ticket)])
  void load()
  startLiveReload(load, () => plugin.request('messages-revision', null), 5_000)
}

export default function InboxPanel() {
  const current = read(inbox)
  const selected = read(recipient)
  const onlyUnread = read(unreadOnly)
  const needs = read(queue)
  const onlyQueue = read(queueOnly)
  const spend = read(budget)
  const all = current?.messages ?? []
  const names = [...new Set(all.map((message) => message.recipient))].filter(Boolean).sort()
  // A refresh may no longer contain the chosen recipient.
  const active = names.includes(selected) ? selected : ALL
  const threads = groupThreads(all)
  const unread = all.filter((message) => message.unread && message.mine).length
  // A thread is listed when any of its messages passes the filters.
  const shown = threads.filter((thread) =>
    thread.messages.some(
      (message) =>
        (active === ALL || message.recipient === active) && (!onlyUnread || message.unread)
    )
  )
  // The catalog has no sheet, so the drawer takes the panel's place.
  if (openTicketId() !== null) {
    return <TicketPage />
  }
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Row justify="between" wrap>
        <Row gap="xs" align="center" wrap>
          <Heading>Inbox</Heading>
          {unread > 0 ? <Badge tone="accent">{`${unread} unread`}</Badge> : null}
          <RouterStatus />
        </Row>
        <Button onPress={() => void load()}>Refresh</Button>
      </Row>
      <OutageBanner />
      <BudgetBanner budget={spend} />
      <Outbox />
      <SampleNotice sample={current?.sample} error={current?.error} reload={load} />
      <Switch label="Needs you only" checked={onlyQueue} onChange={(on) => set(queueOnly, on)} />
      {needs ? (
        <NeedsOmarQueue
          queue={needs}
          threadKeys={new Set(threads.map((thread) => thread.key))}
          onOpen={(key) => {
            set(queueOnly, false)
            openThread(key)
          }}
        />
      ) : null}
      {onlyQueue ? null : (
        <Stack gap="md">
          <Compose onSent={load} />
          {current === null ? <Text muted>Loading messages</Text> : null}
          {current?.error ? <Text muted>{current.error}</Text> : null}
          {all.length > 0 ? (
            <Row justify="between">
              <Select
                label="Recipient"
                labelHidden
                value={active}
                options={[
                  { value: ALL, label: 'All recipients' },
                  ...names.map((name) => ({ value: name, label: name }))
                ]}
                onChange={(value) => set(recipient, value)}
              />
              <Switch label="Unread only" checked={onlyUnread} onChange={(on) => set(unreadOnly, on)} />
            </Row>
          ) : null}
          {all.length >= 100 ? (
            <Text muted>Showing the latest 100 messages; older replies are not listed.</Text>
          ) : null}
          {current && !current.error ? <Threads all={threads} shown={shown} onSent={load} /> : null}
        </Stack>
      )}
    </Stack>
  )
}
