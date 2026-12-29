import { unifiedSidebarView } from '../../shared/settings/unified-sidebar-view'
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import {
  sidebarChoiceContextSchema,
  type SidebarChoiceContext
} from '../../shared/telemetry/schemas/telemetry-worktree-card-event-schemas'
import { TASK_WORKTREE_CARD_PROPERTIES } from '../../shared/worktree/row-display/card-properties'
import type { Store } from '../persistence/loading-store/store'

const DAY = 86_400_000
// Recheck wall time after sleep even where the monotonic timer pauses.
const MAX_WAIT = 15 * 60_000
type Snapshot = EventProps<'sidebar_choice_snapshot'>
type Picker = Snapshot['picker']
type Capture = (name: 'sidebar_choice_snapshot', props: Snapshot) => boolean

export function createSidebarChoiceReporter(
  store: Pick<Store, 'getSettings' | 'getUI' | 'updateSettings'>,
  track: Capture,
  enabled: () => boolean,
  onAvailable: (resume: () => void) => () => void
) {
  const timers = new Map<Picker, NodeJS.Timeout>()

  function cardDetails(folderOnly: boolean) {
    const properties = store.getUI().worktreeCardProperties
    return {
      agent_statuses: properties.includes('inline-agents'),
      branch_or_path: properties.includes('branch'),
      ...(!folderOnly
        ? {
            pull_requests: properties.includes('pr'),
            issues: TASK_WORKTREE_CARD_PROPERTIES.some((property) => properties.includes(property))
          }
        : {}),
      ports: properties.includes('ports'),
      notes: properties.includes('comment')
    }
  }

  function schedule(picker: Picker, delay: number): void {
    clearTimeout(timers.get(picker))
    timers.set(picker, setTimeout(() => report(picker), Math.min(MAX_WAIT, delay)).unref())
  }

  function report(picker: Picker, response?: Readonly<Record<string, unknown>>): void {
    try {
      if (!enabled()) {
        return
      }
      const settings = store.getSettings()
      const telemetry = settings.telemetry
      const saved = telemetry?.sidebarChoices?.[picker]
      if (!telemetry || saved === 'done') {
        return
      }
      // Only the first response starts a window. Resumes need a pending response.
      if ((response && saved) || (!response && !saved)) {
        return
      }
      const now = Date.now()
      if (saved && !Number.isSafeInteger(saved.dueAt)) {
        return
      }
      if (saved && saved.dueAt > now) {
        schedule(picker, saved.dueAt - now)
        return
      }

      const sidebar = unifiedSidebarView(settings)
      const view: Snapshot['view'] = !sidebar
        ? 'unified_off'
        : sidebar.workspaces
          ? 'workspaces'
          : 'threads'
      const observation = {
        phase: saved ? 'day_one' : 'initial',
        after_48h: !!saved && now - saved.dueAt >= DAY,
        view
      } as const
      let context: SidebarChoiceContext
      let snapshot: Snapshot
      if (picker === 'view') {
        context = sidebarChoiceContextSchema.parse(
          saved
            ? saved.context
            : {
                picker,
                outcome: response?.outcome,
                interacted: response?.sidebar_view_interacted,
                starting_view: response?.sidebar_view_start,
                initial_view: view
              }
        )
        if (context.picker !== picker) {
          return
        }
        snapshot = { ...context, ...observation }
      } else {
        const folderOnly =
          saved?.context.picker === 'card'
            ? saved.context.folder_only
            : response?.folder_only === true
        const details = cardDetails(folderOnly)
        context = sidebarChoiceContextSchema.parse(
          saved
            ? saved.context
            : {
                picker,
                outcome: response?.action,
                interacted: response?.display_interacted,
                folder_only: folderOnly,
                initial_agent_statuses: details.agent_statuses,
                initial_branch_or_path: details.branch_or_path,
                ...(!folderOnly
                  ? { initial_pull_requests: details.pull_requests, initial_issues: details.issues }
                  : {}),
                initial_ports: details.ports,
                initial_notes: details.notes
              }
        )
        if (context.picker !== picker) {
          return
        }
        snapshot = { ...context, ...observation, ...details }
      }
      if (!track('sidebar_choice_snapshot', snapshot)) {
        return
      }
      store.updateSettings({
        telemetry: {
          ...telemetry,
          sidebarChoices: {
            ...telemetry.sidebarChoices,
            [picker]: saved ? 'done' : { dueAt: now + DAY, context }
          }
        }
      })
      if (!saved) {
        schedule(picker, DAY)
      }
    } catch (error) {
      console.warn('[telemetry] failed to record sidebar choice', error)
    }
  }

  const unsubscribe = onAvailable(() => {
    report('view')
    report('card')
  })
  return {
    observe(name: string, props: Readonly<Record<string, unknown>>) {
      if (
        name === 'contextual_tour_outcome' &&
        props.tour_id === 'unified-sidebar' &&
        typeof props.sidebar_view_interacted === 'boolean' &&
        props.sidebar_view_start
      ) {
        report('view', props)
      }
      if (
        name === 'worktree_cards_intro_action' &&
        props.from_style === 'v2' &&
        typeof props.display_interacted === 'boolean' &&
        typeof props.folder_only === 'boolean' &&
        (props.action === 'kept' || props.action === 'dismissed')
      ) {
        report('card', props)
      }
    },
    stop() {
      unsubscribe()
      for (const timer of timers.values()) {
        clearTimeout(timer)
      }
      timers.clear()
    }
  }
}
