import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Maximize2, Minimize2, SquareArrowOutUpRight, X } from 'lucide-react'
import { NotionIcon } from '@/components/icons/NotionIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { NotionGetTaskResult } from '../../../../shared/notion/notion-tasks'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { TicketPage } from '../quibo-tickets/TicketPage'
import { useNotionTaskDetail } from '../task-page/notion/use-notion-tasks'
import { checkedHttpsUrl } from './quibo-https-url'
import type { QuiboPipelineRowActions } from './QuiboPipelineRow'
import { QuiboTicketActions } from './QuiboTicketActions'
import { QuiboTicketMenu } from './QuiboTicketMenu'
import { QuiboTicketChanges } from './QuiboTicketChanges'
import { drawerWidthStyle, QuiboTicketDrawerResizeHandle } from './QuiboTicketDrawerResizeHandle'
import type { QuiboStandingAgents } from './QuiboTicketAgents'
import type { QuiboNotionCard } from './QuiboTicketDescription'
import { QuiboMissingTicket } from './QuiboMissingTicket'
import { QuiboTicketMessages } from './QuiboTicketMessages'
import { QuiboTicketMore } from './QuiboTicketMore'
import { QuiboTicketCosts, QuiboTicketEvaluationSection } from './QuiboTicketReports'
import { QuiboTicketSection } from './QuiboTicketSection'
import { QuiboTicketStatus, ticketStatusLabel } from './QuiboTicketStage'
import { QuiboTicketSummary } from './QuiboTicketSummary'
import { TimeAgo } from './QuiboHealthTables'
import { formatComputerName } from './QuiboTopBar'
import { ticketName } from './quibo-external-ticket'
import { useQuiboDrawerTicket } from './use-quibo-drawer-ticket'
import type { QuiboSourcedTicket } from './quibo-work-items'
import { useQuiboTicketComments, useQuiboTicketSteps } from './use-quibo-ticket-steps'
import type { QuiboPipelineData } from './use-quibo-pipeline-rows'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboTicketDrawerState, QuiboTicketRef } from './use-quibo-ticket-drawer'

const WIDTHS = { compact: 460, expanded: 720 }
const NOTION_HOST = /(^|\.)notion\.(so|com|site)$/

type TicketDataProps = Omit<QuiboPipelineData, 'state' | 'activeOrg'> &
  Pick<QuiboPipelineRowActions, 'onOpenWorkspace' | 'onOpenCloudSession'> & {
    state: QuiboShellState
    notionOrganisationId: string | undefined
    agents: QuiboStandingAgents
  }

// The workspace browser is hidden behind the lists, so a link opened there would not be seen.
const openExternal = (url: string): void => {
  openAppHttpLink(url, { destination: 'system' })
}

const isNotionUrl = (value: string | null | undefined): boolean => {
  const url = checkedHttpsUrl(value)
  return url !== null && NOTION_HOST.test(new URL(url).hostname)
}

function useNotionCard(
  ref: QuiboTicketRef,
  state: QuiboShellState,
  organisationId: string | undefined,
  reloads: number
): QuiboNotionCard | null {
  const task = ref.kind === 'notion' ? ref.task : null
  const { result, reload } = useNotionTaskDetail(
    state.target,
    null,
    task?.id ?? null,
    task?.organisationId ?? organisationId
  )
  // Reading again keeps the page on screen until the new answer.
  const [last, setLast] = useState<NotionGetTaskResult | null>(null)
  if (result && result !== last) {
    setLast(result)
  }
  const reloadRef = useRef(reload)
  useEffect(() => {
    reloadRef.current = reload
  })
  useEffect(() => {
    if (reloads > 0) {
      reloadRef.current()
    }
  }, [reloads])
  return ref.kind === 'notion'
    ? { task: ref.task, boardName: ref.boardName, result: result ?? last, retry: reload }
    : null
}

function IconAction({
  label,
  children,
  ...props
}: React.ComponentProps<typeof Button> & { label: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function OpenTicket({
  drawer,
  opened,
  activeOrg,
  widths,
  onWidthChange,
  notionOrganisationId,
  state,
  agents,
  worktreesByRepo,
  ...data
}: TicketDataProps & {
  drawer: QuiboTicketDrawerState
  opened: NonNullable<QuiboTicketDrawerState['opened']>
  activeOrg: QuiboOrgSummary
  widths: typeof WIDTHS
  onWidthChange: (widths: typeof WIDTHS) => void
}): React.JSX.Element {
  const t = useTranslate()
  const panelRef = useRef<HTMLElement>(null)
  const detail = useQuiboDrawerTicket({
    ticket: opened.ticket,
    state,
    activeOrg,
    worktreesByRepo,
    ...data
  })
  const card = useNotionCard(opened.ticket, state, notionOrganisationId, opened.reloads)
  const { ticket, lastTicket, row, computer } = detail
  const steps = useQuiboTicketSteps(ticket, computer?.snapshot?.syncedAt ?? null)
  const messages = useQuiboTicketComments(ticket, computer?.snapshot?.syncedAt ?? null)
  const { expanded, full } = opened

  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [opened.id, full])
  // A decided approval or Expand takes its focused button with it, and Escape needs the focus here.
  const { busyActionId } = state
  useEffect(() => {
    if (document.activeElement === document.body) {
      panelRef.current?.focus({ preventScroll: true })
    }
  }, [busyActionId, ticket, expanded])

  const named = ticket ?? lastTicket
  const title = card?.task.title ?? named?.title ?? ''
  const cardUrl = card?.task.url || row?.sourceUrl || null
  const fromNotion = card !== null || isNotionUrl(cardUrl)
  const internal = named?.internal === true
  const gone = !ticket && !card
  const actions: QuiboPipelineRowActions = {
    onOpenUrl: openExternal,
    onOpenWorkspace: data.onOpenWorkspace,
    onOpenCloudSession: data.onOpenCloudSession
  }

  const openTicket = ({ key, id }: QuiboSourcedTicket): void =>
    drawer.change({ ticket: { kind: 'engine', key, id }, full: false })

  const menu = (
    <QuiboTicketMenu
      ticket={ticket}
      actorRole={computer?.snapshot?.actorRole ?? null}
      onCancelTicket={state.cancelTicket}
    />
  )
  const actionBar = (
    <QuiboTicketActions detail={detail} state={state}>
      {card?.task.url ? (
        <Button
          variant="outline"
          size="xs"
          className="h-7"
          onClick={() => openExternal(card.task.url)}
        >
          <ExternalLink />
          {t('quibo.shell.drawer.openIn', 'Open in {{place}}', { place: card.boardName })}
        </Button>
      ) : null}
    </QuiboTicketActions>
  )
  const more = (
    <>
      <QuiboTicketMore
        detail={detail}
        steps={steps}
        card={card}
        worktreesByRepo={worktreesByRepo}
        {...actions}
      />
      {ticket?.source ? (
        <QuiboTicketCosts ticket={ticket} source={ticket.source} computer={computer} />
      ) : null}
      {ticket?.source && ticket.status === 'done' ? (
        <QuiboTicketEvaluationSection ticket={ticket} source={ticket.source} computer={computer} />
      ) : null}
    </>
  )
  const changes = ticket?.source ? (
    <QuiboTicketChanges ticket={ticket} prUrl={row?.prUrl ?? null} onOpenUrl={openExternal} />
  ) : undefined

  if (full) {
    return (
      <section
        ref={panelRef}
        tabIndex={-1}
        aria-label={t('quibo.shell.drawer.fullLabel', 'Ticket: {{title}}', { title })}
        data-quibo-ticket-drawer="full"
        className="flex min-h-0 flex-1 flex-col outline-none"
      >
        <TicketPage
          ticket={{
            id: named ? ticketName(named) : '',
            title,
            status: !ticket
              ? ((card?.result?.ok ? card.result.task.status : card?.task.status) ?? '')
              : ticketStatusLabel(row, ticket.status, t),
            description: ''
          }}
          overview={
            gone ? (
              <QuiboMissingTicket detail={detail} />
            ) : (
              <div className="mx-auto max-w-4xl pt-4">
                <div className="flex justify-end px-4">{menu}</div>
                {actionBar}
                <QuiboTicketSummary
                  detail={detail}
                  steps={steps}
                  messages={<QuiboTicketMessages messages={messages} all />}
                  card={card}
                  agents={agents}
                  onOpenTicket={openTicket}
                  {...actions}
                />
                {more}
              </div>
            )
          }
          changes={changes}
          onBack={() => drawer.change({ full: false })}
        />
      </section>
    )
  }

  const mode = expanded ? 'expanded' : 'compact'
  const expandLabel = expanded
    ? t('quibo.shell.drawer.collapse', 'Collapse')
    : t('quibo.shell.drawer.expand', 'Expand')
  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label={t('quibo.shell.drawer.label', 'Ticket')}
      data-quibo-ticket-drawer={mode}
      data-testid="quibo-ticket-drawer"
      className="absolute inset-y-0 right-0 z-20 flex flex-col border-l border-border bg-background text-foreground outline-none"
      style={{ width: drawerWidthStyle(widths[mode]) }}
    >
      <QuiboTicketDrawerResizeHandle
        panelRef={panelRef}
        width={widths[mode]}
        onWidthChange={(width) => onWidthChange({ ...widths, [mode]: width })}
      />
      <header className="flex shrink-0 flex-col gap-1.5 px-4 pt-3 pb-3">
        <div className="flex items-start gap-2">
          <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-2">
            <Badge variant="compactMuted">
              {fromNotion ? <NotionIcon /> : null}
              {fromNotion
                ? t('quibo.shell.drawer.fromNotion', 'Notion')
                : internal
                  ? t('quibo.shell.drawer.fromInternal', 'Internal')
                  : t('quibo.shell.drawer.fromEngine', 'Engine')}
            </Badge>
            {named ? (
              <span className="font-mono text-xs text-muted-foreground">{ticketName(named)}</span>
            ) : null}
            <QuiboTicketStatus detail={detail} />
            {ticket?.createdAt ? (
              <span className="truncate text-2xs text-muted-foreground">
                <TimeAgo at={ticket.createdAt} />
              </span>
            ) : null}
            {state.activeComputer.isAllMachines && ticket?.source ? (
              <span className="truncate text-2xs text-muted-foreground">
                {formatComputerName(ticket.source.computerName)}
              </span>
            ) : null}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {gone ? null : (
              <>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => drawer.change({ expanded: !expanded })}
                >
                  {expanded ? <Minimize2 /> : <Maximize2 />}
                  {expandLabel}
                </Button>
                {internal ? null : (
                  <Button
                    variant="outline"
                    size="xs"
                    aria-label={t('quibo.shell.drawer.openFull', 'Open full view')}
                    onClick={() => drawer.change({ full: true })}
                  >
                    <SquareArrowOutUpRight />
                    {t('quibo.shell.drawer.fullView', 'Full view')}
                  </Button>
                )}
              </>
            )}
            {menu}
            <IconAction label={t('quibo.shell.drawer.close', 'Close')} onClick={drawer.list.close}>
              <X />
            </IconAction>
          </div>
        </div>
        <h2 className="text-base leading-snug font-semibold break-words">{title}</h2>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        {gone ? (
          <QuiboMissingTicket detail={detail} />
        ) : (
          <>
            {actionBar}
            <QuiboTicketSummary
              detail={detail}
              steps={steps}
              messages={<QuiboTicketMessages messages={messages} all={expanded} />}
              card={card}
              agents={agents}
              onOpenTicket={openTicket}
              {...actions}
            />
            {expanded ? (
              <>
                {more}
                {changes ? (
                  <QuiboTicketSection id="changes" title={t('quibo.ticket.tabChanges', 'Changes')}>
                    <div className="-mx-4">{changes}</div>
                  </QuiboTicketSection>
                ) : null}
              </>
            ) : (
              <div className="border-t border-border px-4 py-3">
                <div className="rounded-md border border-dashed border-border">
                  <Button
                    variant="ghost-muted"
                    size="toolbar"
                    className="w-full"
                    onClick={() => drawer.change({ expanded: true })}
                  >
                    <Maximize2 />
                    {ticket
                      ? t(
                          'quibo.shell.drawer.expandHint',
                          'Expand for links, full activity, runs & costs'
                        )
                      : t('quibo.shell.drawer.expandLinks', 'Expand for the description and links')}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}

/**
 * The Tasks and Pipeline lists with the ticket drawer over them. A row opens it through
 * `useQuiboTicketDrawer().list`; the full view covers the list, which stays as it was.
 */
export function QuiboTicketDrawerHost({
  drawer,
  children,
  ...data
}: TicketDataProps & {
  drawer: QuiboTicketDrawerState
  children: React.ReactNode
}): React.JSX.Element {
  const [widths, setWidths] = useState(WIDTHS)
  const { opened } = drawer
  const { activeOrg } = data.state
  return (
    <>
      <div className={opened?.full ? 'hidden' : 'contents'}>{children}</div>
      {opened && activeOrg ? (
        <OpenTicket
          key={
            opened.ticket.kind === 'notion' ? opened.ticket.task.id : JSON.stringify(opened.ticket)
          }
          drawer={drawer}
          opened={opened}
          activeOrg={activeOrg}
          widths={widths}
          onWidthChange={setWidths}
          {...data}
        />
      ) : null}
    </>
  )
}
