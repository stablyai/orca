import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import type {
  AgentSessionRewindCheckpointAvailability,
  AgentSessionRewindResult
} from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import {
  createAgentSessionRewindHook,
  type AgentSessionRewindInput
} from '../../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { sayNativeChatRewind } from './native-chat-rewind-copy'
import {
  createNativeChatRewindDialogController,
  type NativeChatRewindDialogController
} from './NativeChatRewindDialog'
import {
  useNativeChatViewGuard,
  useNativeChatViewGuardRef
} from '../../pane/ownership/native-chat-view-memory'
import type {
  CaptureStructuredAgentSessionPresentation,
  StructuredAgentSessionWriteOutcome
} from '../../session/structured/writes/use-structured-agent-session-mutate'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { returnMessageToComposer } from '../../session/structured/delivery/structured-agent-session-message-hand-back'
import type { NativeChatRewindSurface } from './use-native-chat-rewind-host'
import {
  nativeChatRewindPrompt,
  previewNativeChatRewindFiles,
  restoreNativeChatRewindFiles,
  type NativeChatCheckpointClient
} from './native-chat-rewind-files'
import { restoreNativeChatFilesOnly } from './native-chat-restore-files-only'

export type RewindInput = Omit<
  AgentSessionRewindInput,
  'capturePresentation' | 'returnToComposer' | 'send' | 'notify'
> & {
  capturePresentation: CaptureStructuredAgentSessionPresentation
  /** The composer the discarded message returns to, after whatever is typed there. */
  composerScopeKey?: string
  /** The host's per-turn file checkpoints; absent where the host can't restore files. */
  checkpoints?: NativeChatCheckpointClient
  send: (fields: {
    itemId: string
    expectedEpoch: string
    restoreFiles?: boolean
  }) => Promise<StructuredAgentSessionWriteOutcome<AgentSessionRewindResult>>
  checkCheckpoint?: (itemId: string) => Promise<AgentSessionRewindCheckpointAvailability>
}

// Kept with the chat tab and its conversation: a view released mid-rewind returns still refusing sends, and a
// late reply for a replaced conversation never blocks the new one.
const useAgentSessionRewind = createAgentSessionRewindHook(
  { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState },
  sayNativeChatRewind,
  {
    useGuardRef: (name, initial) => useNativeChatViewGuardRef(`rewind-${name}`, initial),
    useGuardState: (name, initial) => {
      const [value, set] = useNativeChatViewGuard(`rewind-${name}`, initial)
      return [value, set]
    }
  }
)
const notify = { error: toast.error, message: toast.message }

export function useNativeChatRewind(input: RewindInput) {
  // The message whose files the user chose to restore, set on confirm and spent by its rewind.
  const restoreFilesFor = useRef<string | null>(null)
  const rewind = useAgentSessionRewind(
    useMemo(() => {
      const scope = input.composerScopeKey
      const { checkpoints } = input
      return {
        ...input,
        // Files follow the chat only once the chat itself went back; a refused rewind keeps both.
        send: async (fields: Parameters<RewindInput['send']>[0]) => {
          const outcome = await input.send(fields)
          const restore = restoreFilesFor.current === fields.itemId
          restoreFilesFor.current = null
          if (restore && checkpoints && outcome.kind === 'done') {
            // Awaited, so the rewind stays pending (sends wait) until the files are back.
            await restoreNativeChatRewindFiles(checkpoints, fields.itemId)
          }
          return outcome
        },
        notify,
        ...(scope
          ? {
              returnToComposer: (itemId: string, message: AgentJournalMessageItem) => {
                returnMessageToComposer(
                  scope,
                  `rewound-${itemId}`,
                  message.blocks,
                  undefined,
                  undefined,
                  message.skills
                )
              }
            }
          : {})
      }
    }, [input])
  )
  const [dialogController] = useState<NativeChatRewindDialogController>(
    createNativeChatRewindDialogController
  )
  const checkCheckpointRef = useRef(input.checkCheckpoint)
  useLayoutEffect(() => {
    checkCheckpointRef.current = input.checkCheckpoint
  }, [input.checkCheckpoint])
  const sharedRequest = rewind.request
  const checkpoints = input.checkpoints
  const request = useCallback(
    (itemId: string, confirm: ConfirmationDialogContextValue) =>
      sharedRequest(itemId, async () => {
        // A host with git checkpoints (upstream's rewindCheckpoint) asks in the rewind dialog.
        const checkCheckpoint = checkCheckpointRef.current
        if (checkCheckpoint && dialogController.hasHost()) {
          return dialogController.open(itemId, checkCheckpoint)
        }
        restoreFilesFor.current = null
        const preview = await previewNativeChatRewindFiles(checkpoints, itemId)
        return confirm({
          title: translate('components.native-chat.rewind.title', 'Rewind to here?'),
          ...nativeChatRewindPrompt(preview, (restoreFiles) => {
            restoreFilesFor.current = restoreFiles ? itemId : null
          }),
          confirmLabel: translate('components.native-chat.rewind.confirm', 'Rewind'),
          cancelLabel: translate('components.native-chat.rewind.cancel', 'Cancel'),
          confirmVariant: 'destructive',
          // Destructive: Enter or Space on open must never rewind or flip the files choice.
          initialFocus: 'cancel'
        })
      }),
    [checkpoints, dialogController, sharedRequest]
  )
  const shared = rewind.surface
  const restoreFiles = useMemo(
    () =>
      checkpoints
        ? (itemId: string, confirm: ConfirmationDialogContextValue) =>
            restoreNativeChatFilesOnly(checkpoints, itemId, confirm)
        : undefined,
    [checkpoints]
  )
  const surface = useMemo<NativeChatRewindSurface | undefined>(
    () => shared && { ...shared, request, ...(restoreFiles ? { restoreFiles } : {}) },
    [shared, request, restoreFiles]
  )
  return { ...rewind, request, surface, dialogController }
}
