// @vitest-environment happy-dom

import { act, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useWebhookActions, type WebhookActions } from './use-webhook-actions'
import { setWebhookHostTransportForTests } from './webhook-host-client'
import { webhookSummaryFixture } from './webhook-summary.test-fixture'

const answers: (() => void)[] = []
const roots: ReturnType<typeof createRoot>[] = []

beforeEach(() => {
  answers.length = 0
  setWebhookHostTransportForTests(
    () =>
      new Promise((resolve) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers webhooks.sample, whose result is a call id.
        answers.push(() => resolve({ callId: 'call-1' } as never))
      })
  )
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  setWebhookHostTransportForTests(null)
})

const newRoot = (): ReturnType<typeof createRoot> => {
  const root = createRoot(document.createElement('div'))
  roots.push(root)
  return root
}

type Seen = { actions?: WebhookActions }

function Probe({ hookId, seen }: { hookId: string; seen: Seen }): null {
  seen.actions = useWebhookActions({ kind: 'local' }, webhookSummaryFixture({ hookId }), 'billing')
  return null
}

/** One view of a hook's actions, such as a setup card or a Webhooks row. */
function view(hookId: string) {
  const seen: Seen = {}
  const elementFor = (id: string) => (
    <ConfirmationDialogProvider>
      <Probe hookId={id} seen={seen} />
    </ConfirmationDialogProvider>
  )
  return {
    element: elementFor(hookId),
    elementFor,
    actions: (): WebhookActions => seen.actions!
  }
}

function send(hookId: string): void {
  const sender = view(hookId)
  act(() => newRoot().render(sender.element))
  act(() => sender.actions().sendSample())
}

it('holds only Send on a view opened while another view’s sample is unanswered', async () => {
  send('wh_ActionsTest00001')
  const other = view('wh_ActionsTest00001')
  act(() => newRoot().render(other.element))
  // Pause and Delete read `busy`: a slow sample must not hold them.
  expect(other.actions().busy).toBe(false)
  expect(other.actions().sampling).toBe(true)

  await act(async () => answers[0]!())
  expect(other.actions().sampling).toBe(false)
})

it('frees Send when the sample is answered between the first render and its effect', async () => {
  send('wh_ActionsTest00002')
  const late = view('wh_ActionsTest00002')
  // A layout effect runs after the render and before the passive effect that looks for the sample.
  function AnswerBeforeEffects(): null {
    useLayoutEffect(() => answers[0]!(), [])
    return null
  }
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = false
  try {
    newRoot().render(
      <>
        {late.element}
        <AnswerBeforeEffects />
      </>
    )
    await vi.waitFor(() => {
      expect(answers).toHaveLength(1)
      expect(late.actions().busy).toBe(false)
      expect(late.actions().sampling).toBe(false)
    })
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous
  }
})

it('turns Send off on a view that was already open when another one sends', async () => {
  const first = view('wh_ActionsTest00003')
  const second = view('wh_ActionsTest00003')
  act(() => newRoot().render(first.element))
  act(() => newRoot().render(second.element))

  act(() => first.actions().sendSample())
  expect(second.actions().sampling).toBe(true)
  expect(second.actions().busy).toBe(false)

  await act(async () => answers[0]!())
  expect(first.actions().sampling).toBe(false)
  expect(second.actions().sampling).toBe(false)
})

it('keeps following the new hook when the old hook’s sample is answered', async () => {
  send('wh_ActionsTest0000A')
  send('wh_ActionsTest0000B')
  const moved = view('wh_ActionsTest0000A')
  const root = newRoot()
  act(() => root.render(moved.element))
  act(() => root.render(moved.elementFor('wh_ActionsTest0000B')))

  await act(async () => answers[0]!())
  expect(moved.actions().sampling).toBe(true)
  await act(async () => answers[1]!())
  expect(moved.actions().sampling).toBe(false)
})
