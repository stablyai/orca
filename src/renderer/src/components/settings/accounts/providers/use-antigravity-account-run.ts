import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AntigravityAccountAction } from './AntigravityAgyAccountRows'
import { documentShown } from '@/runtime/provider-accounts/sign-in/use-agy-login-change'

type AccountAction = AntigravityAccountAction | 'Reorder'
type AccountActionArgument = string | readonly string[]
type QueuedClick = { action: AccountAction; argument?: AccountActionArgument; host: string }
type PerformAccountAction = (
  action: AccountAction,
  argument: AccountActionArgument | undefined,
  keepShown: boolean
) => Promise<void>

type AccountRunState = {
  perform: PerformAccountAction
  mounted: RefObject<boolean>
  pending: RefObject<boolean>
  rereadQueued: RefObject<boolean>
  queuedClick: RefObject<QueuedClick | null>
  host: string
  setBusy: (busy: boolean) => void
}

function takeClick(slot: RefObject<QueuedClick | null>): QueuedClick | null {
  const click = slot.current
  slot.current = null
  return click
}

function cancelledTitle(action: AccountAction): string | null {
  switch (action) {
    case 'Select':
      return translate('accounts.antigravity.noSwitch', 'Antigravity account wasn’t switched')
    case 'Remove':
      return translate('accounts.antigravity.noRemoval', 'Antigravity account wasn’t removed')
    case 'AddCurrent':
      return translate('accounts.antigravity.noSave', 'Current Antigravity login wasn’t saved')
    case 'Reorder':
      return translate('accounts.antigravity.noReorder', 'Antigravity account order wasn’t changed')
    case 'List':
    case 'ReadCurrent':
      return null
  }
}

// Why module scope: React Compiler cannot compile a component-scoped function that calls itself.
function runAccountAction(
  state: AccountRunState,
  action: AccountAction,
  argument?: AccountActionArgument,
  keepShown = false
): Promise<void> {
  if (!state.mounted.current) {
    return Promise.resolve()
  }
  if (state.pending.current) {
    // A click is only possible during a background re-read, which leaves the rows enabled.
    if (!keepShown) {
      state.queuedClick.current = { action, argument, host: state.host }
      state.setBusy(true)
    }
    if (keepShown && action === 'List') {
      state.rereadQueued.current = true
    }
    return Promise.resolve()
  }
  state.pending.current = true
  if (!keepShown) {
    state.setBusy(true)
  }
  return state.perform(action, argument, keepShown).finally(() => {
    state.pending.current = false
    if (state.mounted.current) {
      state.setBusy(false)
    }
    const click = takeClick(state.queuedClick)
    if (click && state.mounted.current) {
      void runAccountAction(state, click.action, click.argument)
    } else if (state.rereadQueued.current && state.mounted.current) {
      state.rereadQueued.current = false
      // A hidden window reads again once shown, from its reopened login stream.
      if (documentShown()) {
        void runAccountAction(state, 'List', undefined, true)
      }
    }
  })
}

/** Runs one account action at a time. A click made while another action is in flight shows the
 *  rows busy and runs once it ends; a background re-read asked for meanwhile runs after that.
 *  `keepShown`: a background re-read, which leaves the rows enabled. */
export function useAntigravityAccountRun(
  perform: PerformAccountAction,
  mounted: RefObject<boolean>,
  host: string
): {
  busy: boolean
  pending: RefObject<boolean>
  run: (
    action: AccountAction,
    argument?: AccountActionArgument,
    keepShown?: boolean
  ) => Promise<void>
} {
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const rereadQueued = useRef(false)
  const queuedClick = useRef<QueuedClick | null>(null)

  // A settling List must not start a queued mutation between unmount and passive cleanup.
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      rereadQueued.current = false
      const click = takeClick(queuedClick)
      const title = click && cancelledTitle(click.action)
      if (click && title) {
        toast.warning(title, {
          description: translate(
            'accounts.antigravity.retryCancelled',
            'To try again, open AI Provider Accounts for {{host}} in Settings.',
            { host: click.host }
          ),
          duration: 10_000
        })
      }
    }
  }, [mounted])

  function run(action: AccountAction, argument?: AccountActionArgument, keepShown = false) {
    return runAccountAction(
      { perform, mounted, pending, rereadQueued, queuedClick, setBusy, host },
      action,
      argument,
      keepShown
    )
  }

  return { busy, pending, run }
}
