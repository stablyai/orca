import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent
} from 'react'
import { toast } from 'sonner'
import { pressedEffortStep } from '@/components/native-chat/composer/editor/NativeChatComposerField'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useTranslate } from '@/i18n/use-translate'
import { captureRuntimeEnvironmentMachine } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { StartPageHostUpdate } from '@/lib/workspace/creation/start-page-host-update'
import { useStartPageTaskFact } from './use-start-page-task'

/** How long an updated host may take to list its agents before Send is the user's again. */
const FORM_READY_TIMEOUT_MS = 30_000

type Waiting = {
  hostId: string
  hostName: string
  task: string
  destination: string
  isSameMachine: () => boolean
}

const taskKey = ({
  text,
  images,
  document,
  skillOrigin,
  pastedTextFiles,
  targetSelection
}: NativeChatComposerDraft): string =>
  JSON.stringify([text, images, document, skillOrigin, pastedTextFiles, targetSelection])

const KEYS_THAT_CHANGE_NOTHING: ReadonlySet<string> = new Set([
  'Tab',
  'Escape',
  'Shift',
  'Control',
  'Alt',
  'Meta'
])

/** The task says itself whether it changed, and the line has its own "Don't send". */
function mayChangeChoices({ target }: SyntheticEvent): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-native-chat-prompt-editor], [data-host-update-line]') === null &&
    target.closest(
      'button, a, input, textarea, select, label, [role^="menuitem"], [role="option"]'
    ) !== null
  )
}

/** "Update & send": sends what was there at the press, once the host it is for can take it. */
export function useSendAfterHostUpdate({
  update,
  hostId,
  draftScopeKey,
  readDestination,
  canSend,
  send
}: {
  update: StartPageHostUpdate | null
  hostId: string | null | undefined
  draftScopeKey: string
  /** Where and with what the task starts, which the host's return can change without a press. */
  readDestination: () => string
  canSend: boolean
  send: () => void
}) {
  const t = useTranslate()
  const [waiting, setWaiting] = useState<Waiting | null>(null)
  // What a failed update left unsent; its retry sends too, if all of it is still the same.
  const [unsent, setUnsent] = useState<Waiting | null>(null)
  const shown = useAppStateViewActive()
  const sameTask = useStartPageTaskFact(
    waiting && draftScopeKey,
    (task) => taskKey(task) === waiting?.task
  )
  const running = update?.running === true
  const phase = update?.entry?.phase
  const stopped =
    update !== null && !running && !update.checking && phase !== 'updated' && phase !== 'current'
  const holds = waiting !== null && shown && sameTask && waiting.hostId === hostId && !stopped
  if (waiting && !holds) {
    setWaiting(null)
    setUnsent(shown && stopped && phase === 'failed' ? waiting : null)
  } else if (unsent && !shown) {
    setUnsent(null)
  }
  const cancel = (): void => {
    setWaiting(null)
    setUnsent(null)
  }

  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const submitIfUnchanged = useLatestHandler((request: Waiting, ready: boolean) => {
    if (!mounted.current || !shown || request.hostId !== hostId) {
      return
    }

    if (
      ready &&
      canSend &&
      request.isSameMachine() &&
      request.destination === readDestination() &&
      request.task === taskKey(readNativeChatComposerDraft(draftScopeKey))
    ) {
      send()
      return
    }
    toast.warning(
      t(
        'startPage.hostUpdate.notSent',
        "Orca on {{host}} is updated, but your task wasn't sent. Check the choices under it, then send it.",
        { host: request.hostName }
      )
    )
  })
  const finish = useEffectEvent((ready: boolean) => {
    cancel()
    if (waiting) {
      // Submit outside the effect so the composer can flush its draft first.
      queueMicrotask(() => submitIfUnchanged(waiting, ready))
    }
  })
  useEffect(() => {
    if (!holds || running) {
      return
    }
    if (canSend) {
      finish(true)
      return
    }
    const timer = window.setTimeout(() => finish(false), FORM_READY_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [holds, running, canSend])

  return {
    waitingFor: holds ? waiting.hostName : null,
    updateAndSend: (): void => {
      const host = parseExecutionHostId(hostId)
      if (!update || !hostId || host?.kind !== 'runtime') {
        return
      }
      const { entry, hostName } = update
      const destination = readDestination()
      const task = taskKey(readNativeChatComposerDraft(draftScopeKey))
      const onlyRetries = entry?.phase === 'failed' && !entry.managedCheckFailed
      const isSame =
        unsent?.hostId === hostId &&
        unsent.isSameMachine() &&
        unsent.task === task &&
        unsent.destination === destination
      setUnsent(null)
      if (!onlyRetries || isSame) {
        const { isProven } = captureRuntimeEnvironmentMachine(host.environmentId)
        setWaiting({ hostId, hostName, task, destination, isSameMachine: isProven })
      }
      update.onUpdate()
    },
    cancel,
    /** For around the form: what the user does to it meanwhile takes the promise back. */
    cancelOnChange: {
      onPointerDownCapture: (event: SyntheticEvent): void => {
        if (waiting && mayChangeChoices(event)) {
          cancel()
        }
      },
      onKeyDownCapture: (event: KeyboardEvent): void => {
        if (
          waiting &&
          ((pressedEffortStep(event.nativeEvent) !== null &&
            readNativeChatComposerDraft(draftScopeKey).text === '') ||
            (!KEYS_THAT_CHANGE_NOTHING.has(event.key) && mayChangeChoices(event)))
        ) {
          cancel()
        }
      }
    }
  }
}
