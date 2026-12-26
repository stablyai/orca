import { useRef, useState } from 'react'
import { BottomDrawerModalHost } from '../../../../components/bottom-drawer/bottom-drawer-modal-host'
import {
  mobileNativeChatDraftDestination,
  useMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import { readMobileNativeChatSkillOrigin } from '../drafts/mobile-native-chat-draft-store'
import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from '../delivery/mobile-native-chat-send'
import {
  composeAnnotatedMessageText,
  isMobileAnnotationExemptCommandDraft,
  type MobileNativeChatAnnotationSelection,
  type MobileNativeChatDraftAnnotation
} from './mobile-native-chat-annotations'
import {
  addMobileNativeChatDraftAnnotation,
  clearMobileNativeChatDraftAnnotations,
  consumeMobileNativeChatDraftAnnotations,
  removeMobileNativeChatDraftAnnotationItem,
  updateMobileNativeChatDraftAnnotationItem
} from './mobile-native-chat-draft-annotations'
import {
  MobileNativeChatAnnotationEditorSheet,
  type MobileNativeChatAnnotationEditorTarget
} from './MobileNativeChatAnnotationEditorSheet'
import { MobileNativeChatAnnotationsSheet } from './MobileNativeChatAnnotationsSheet'

type ScopedEditorState = {
  readonly scope: string
  readonly target: MobileNativeChatAnnotationEditorTarget
  readonly returnToReview: boolean
}

const NO_ANNOTATIONS: readonly MobileNativeChatDraftAnnotation[] = []

/** Coordinates per-tab draft annotations, editor/review sheets, and send-time composition for one composer. */
export function useMobileNativeChatAnnotations(args: {
  draftScopeKey: string | null | undefined
  sendSurfaceId: string
  editing: boolean
  value: string
  sendReady: boolean
  sending: boolean
  canSend: boolean
  inFlight: () => boolean
  consumeLocalCommand: () => boolean
  deliver: (run: () => Promise<boolean>, onAccepted: () => void) => Promise<void>
  sendThroughGoal: (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>
  stripHiddenEdit?: (before: string, after: string) => string
  onAccepted: (keepFocus: boolean) => void
}) {
  const {
    draftScopeKey,
    sendSurfaceId,
    editing,
    value,
    sendReady,
    sending,
    canSend,
    inFlight,
    consumeLocalCommand,
    deliver,
    sendThroughGoal,
    stripHiddenEdit,
    onAccepted
  } = args
  const scope = editing ? null : (draftScopeKey ?? null)
  const stored = useMobileNativeChatDraftInputs(scope, 'annotations')
  const items = scope ? stored : NO_ANNOTATIONS
  const [editorState, setEditorState] = useState<ScopedEditorState | null>(null)
  const [reviewScope, setReviewScope] = useState<string | null>(null)
  const nonceRef = useRef(0)

  const editorTarget = scope !== null && editorState?.scope === scope ? editorState.target : null
  const reviewOpen =
    scope !== null && reviewScope === scope && items.length > 0 && editorTarget === null
  const canSendAll = items.length > 0 && sendReady

  const openCreate = (selection: MobileNativeChatAnnotationSelection): void => {
    if (!scope) {
      return
    }
    const quote = stripHiddenEdit ? stripHiddenEdit('', selection.quote) : selection.quote
    if (!quote.trim()) {
      return
    }
    nonceRef.current += 1
    setReviewScope(null)
    setEditorState({
      scope,
      target: {
        mode: 'create',
        quote,
        ...(selection.replyId ? { replyId: selection.replyId } : {}),
        nonce: nonceRef.current
      },
      returnToReview: false
    })
  }

  const openEdit = (annotation: MobileNativeChatDraftAnnotation): void => {
    if (!scope) {
      return
    }
    setEditorState({
      scope,
      target: { mode: 'edit', annotation },
      returnToReview: true
    })
  }

  const saveEditor = (comment: string): void => {
    if (!scope || !editorState || editorState.scope !== scope) {
      return
    }
    if (editorState.target.mode === 'create') {
      const cleanQuote = stripHiddenEdit
        ? stripHiddenEdit('', editorState.target.quote)
        : editorState.target.quote
      const cleanComment = stripHiddenEdit ? stripHiddenEdit('', comment) : comment
      addMobileNativeChatDraftAnnotation(scope, {
        quote: cleanQuote,
        comment: cleanComment,
        replyId: editorState.target.replyId
      })
    } else {
      const cleanComment = stripHiddenEdit
        ? stripHiddenEdit(editorState.target.annotation.comment, comment)
        : comment
      updateMobileNativeChatDraftAnnotationItem(
        scope,
        editorState.target.annotation.id,
        cleanComment
      )
    }
  }

  const closeEditor = (): void => {
    const shouldReturn = editorState?.returnToReview === true && editorState.scope === scope
    setEditorState(null)
    if (!shouldReturn) {
      setReviewScope(null)
    }
  }

  const prepareSend = (
    intent: MobileNativeChatSendIntent | undefined,
    annotationsOnly: boolean
  ): {
    text: string
    intent: MobileNativeChatSendIntent | undefined
    consumeIfAccepted: () => void
  } => {
    const skillOrigin = readMobileNativeChatSkillOrigin(sendSurfaceId)
    const exempt = !annotationsOnly && isMobileAnnotationExemptCommandDraft(value, skillOrigin)
    const submitted = !editing && !exempt && items.length > 0 ? [...items] : []
    const composerText = annotationsOnly ? '' : value
    if (submitted.length === 0) {
      return { text: composerText, intent, consumeIfAccepted: () => {} }
    }
    const destination = scope ? mobileNativeChatDraftDestination(scope) : null
    return {
      text: composeAnnotatedMessageText(composerText, submitted),
      intent: { ...intent, annotations: { items: submitted, composerText } },
      consumeIfAccepted: () => {
        if (destination?.active) {
          consumeMobileNativeChatDraftAnnotations(destination, submitted)
        }
      }
    }
  }

  const handleSend = async (
    intent?: MobileNativeChatSendIntent,
    keepFocus = false,
    annotationsOnly = false
  ): Promise<void> => {
    const allowed = annotationsOnly ? canSendAll : canSend || canSendAll
    if (!allowed || inFlight() || (!annotationsOnly && consumeLocalCommand())) {
      return
    }
    const prepared = prepareSend(intent, annotationsOnly)
    await deliver(
      async () => {
        let reportedOutcome: MobileNativeChatSendOutcome | null = null
        const nextIntent = prepared.intent
          ? {
              ...prepared.intent,
              onOutcome: (outcome: MobileNativeChatSendOutcome) => {
                reportedOutcome = outcome
                prepared.intent?.onOutcome?.(outcome)
              }
            }
          : undefined
        const accepted = await sendThroughGoal(prepared.text, nextIntent)
        const shouldConsume =
          reportedOutcome !== null
            ? reportedOutcome === 'accepted' || reportedOutcome === 'queued'
            : accepted
        if (shouldConsume) {
          prepared.consumeIfAccepted()
        }
        return shouldConsume
      },
      () => onAccepted(keepFocus)
    )
  }

  const handleSendAll = (): void => {
    if (!canSendAll) {
      return
    }
    setReviewScope(null)
    const skillOrigin = readMobileNativeChatSkillOrigin(sendSurfaceId)
    void handleSend(undefined, false, isMobileAnnotationExemptCommandDraft(value, skillOrigin))
  }

  const sheets = editing ? null : (
    <BottomDrawerModalHost>
      <MobileNativeChatAnnotationsSheet
        visible={reviewOpen}
        dismissKeyboardOnHide={editorTarget === null}
        annotations={items}
        canSend={canSendAll}
        sending={sending}
        onEdit={openEdit}
        onDelete={(id) => scope && removeMobileNativeChatDraftAnnotationItem(scope, id)}
        onClearAll={() => {
          if (scope) {
            clearMobileNativeChatDraftAnnotations(scope)
            setReviewScope(null)
          }
        }}
        onSendAll={handleSendAll}
        onClose={() => setReviewScope(null)}
      />
      <MobileNativeChatAnnotationEditorSheet
        target={editorTarget}
        zIndex={1001}
        stripEdit={stripHiddenEdit}
        onSave={saveEditor}
        onClose={closeEditor}
      />
    </BottomDrawerModalHost>
  )

  return {
    count: items.length,
    sheets,
    edgeTab: {
      count: items.length,
      canSend: canSendAll,
      onComment: scope ? openCreate : undefined,
      onOpenReview: () => scope && items.length > 0 && setReviewScope(scope),
      onSendAll: handleSendAll
    },
    handleSend
  }
}
