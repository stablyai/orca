import { useContext, useEffect, useMemo, useRef } from 'react'
import { MobileQueuedMessageComposerContext } from './mobile-queued-message-composer-context'
import { Text, View, type TextInputInstance } from 'react-native'
import { MobileNativeChatComposer } from '../../composer/MobileNativeChatComposer'
import type { MobileQueuedMessageInlineEditor } from './mobile-queued-message-edit-draft'
import { useMobileNativeChatFileAttachments } from '../../composer/attachments/use-mobile-native-chat-file-attachments'
import { useMobileNativeChatImageUpload } from '../../composer/attachments/use-mobile-native-chat-image-upload'
import {
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../../composer/drafts/mobile-native-chat-draft-inputs'
import { prepareQueuedMessageEditText } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit-command'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  resolveBotItemOwnerName,
  type BotItemOwner
} from '../../../../../../src/shared/bots/items/bot-item-owner'
import { MobileAgentMessageSenders } from '../../transcript/agent-messages/MobileAgentMessageSenders'
import { queuedMessageStylesSheet } from './mobile-native-chat-queued-message-styles'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useNativeChatFontScale } from '../../preferences/native-chat-text-settings'
import { chatMetaType } from '../../transcript/messages/mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useClientState } from '../../../../query/host-mutation'
import { MobileNativeChatRowOverlaysContext } from '../../transcript/message-actions/mobile-native-chat-row-overlays'

export function MobileQueuedMessageComposer({
  editor,
  from,
  itemOwner
}: {
  editor: MobileQueuedMessageInlineEditor
  from: AgentMessageSource | undefined
  itemOwner?: BotItemOwner
}): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const caption = [styles.caption, chatMetaType(useNativeChatFontScale())]
  const t = useMobileTranslation()
  const context = useContext(MobileQueuedMessageComposerContext)
  const inputRef = useRef<TextInputInstance>(null)
  const emptyHandle = useRef<string | null>(null)
  const inputs = useMobileNativeChatDraftInputs(editor.scopeKey)
  const { imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const client = editor.client ?? imageSource?.client ?? null
  const connState = useClientState(client)
  const { sessionId } = editor
  const canUpload = connState === 'connected' && Boolean(client)
  const files = useMobileNativeChatFileAttachments({
    client,
    sessionId,
    scopeKey: editor.scopeKey,
    enabled: !editor.saving && canUpload,
    showToast: (message) => context?.onError(message)
  })
  const images = useMobileNativeChatImageUpload({
    client,
    activeHandleRef: emptyHandle,
    getActiveWorktreeConnectionId: async () => null,
    connState,
    scopeKey: editor.scopeKey,
    structuredNativeChat: true,
    attachmentSessionId: context?.phoneAttachments ? sessionId : null,
    showToast: (message) => context?.onError(message),
    onImagesUploaded: (scope, images) =>
      updateMobileNativeChatDraftInputs(scope, (current) => ({
        ...current,
        images: [...current.images, ...images.map((image) => ({ ...image, id: createUuidV4() }))]
      }))
  })
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  const agent = editor.agent ?? context?.agent ?? 'codex'
  const reported =
    editor.agent && editor.agent !== context?.agent
      ? undefined
      : context?.structured?.catalog.reported
  // As on desktop, a host-set goal is an action, not text a queued message can hold.
  const hostSetsGoals = context?.structured?.threadGoal?.changes === 'host'
  const opensMcpPanel = context?.structured?.mcpPanel != null
  const acceptsText = useMemo(
    () =>
      prepareQueuedMessageEditText(
        agent,
        reported,
        hostSetsGoals,
        context?.interactionModeSupported === true,
        opensMcpPanel
      ),
    [agent, reported, hostSetsGoals, context?.interactionModeSupported, opensMcpPanel]
  )
  const refuseCommand = (text: string): boolean => {
    if (acceptsText(text)) {
      return false
    }
    context?.onError(
      t(
        'session.queuedMessageComposer.commandsNotAllowed',
        "Commands can't be saved in a queued message."
      )
    )
    return true
  }
  return (
    <View testID="queued-card-editor">
      <View style={styles.editorHeading}>
        <Text style={caption}>{t('session.queuedMessageComposer.editing', 'Editing message')}</Text>
        {from ? (
          <MobileAgentMessageSenders queued from={from} />
        ) : itemOwner && resolveBotItemOwnerName(itemOwner) ? (
          <Text style={caption} numberOfLines={1}>
            {t('bots.items.chat.forBot', 'For {{name}}', {
              name: resolveBotItemOwnerName(itemOwner)
            })}
          </Text>
        ) : null}
      </View>
      <MobileNativeChatComposer
        inputRef={inputRef}
        draftScopeKey={editor.scopeKey}
        insertDictation={editor.insertDictation}
        agent={editor.agent ?? context?.agent}
        value={editor.text}
        onChangeText={editor.change}
        onSend={() => editor.save()}
        editSession={{
          cancel: editor.cancel,
          locked: editor.saving,
          refuseCommand,
          interactionModeSupported: context?.interactionModeSupported
        }}
        sendSurfaceId={editor.scopeKey}
        getSendCompletionGeneration={() => 0}
        getComposerEditGeneration={() => 0}
        disabled={editor.saving}
        sendDisabled={!editor.canSave}
        structured={
          context?.structured
            ? {
                ...context.structured,
                files: files.files,
                onAttachFiles: canUpload && sessionId ? () => void files.attachFiles() : undefined,
                onAttachPastedText: context.structured.onAttachPastedText
                  ? (files.attachPastedText ?? undefined)
                  : undefined,
                onPasteFiles: context.structured.onPasteFiles
                  ? (files.attachPastedFiles ?? undefined)
                  : undefined,
                onRemoveFile: (id) => files.removeFiles([id])
              }
            : null
        }
        skillDiscovery={context?.skillDiscovery}
        onNeedSkills={context?.onNeedSkills}
        filePaths={context?.filePaths}
        onNeedFiles={context?.onNeedFiles}
        fileReference={context?.fileReference}
        onPickSkill={({ name, path, token }) => {
          updateMobileNativeChatDraftInputs(editor.scopeKey, (current) => ({
            ...current,
            // As a composer pick: it replaces the file its name held, or drops it when it names none.
            skills: [
              ...current.skills.filter((held) => held.name !== name),
              ...(path ? [{ name, path }] : [])
            ]
          }))
          editor.pickSkill?.(token)
        }}
        attachments={[...inputs.images]}
        onRemoveAttachment={editor.imagesCapable ? editor.removeImage : undefined}
        onAttachImage={
          editor.imagesCapable && canUpload
            ? () => {
                void images.attachImage('library')
              }
            : undefined
        }
        fileActions={
          editor.imagesCapable && canUpload
            ? { attach: () => void images.attachFiles(), paste: images.attachPastedFiles }
            : undefined
        }
        onPasteImages={
          editor.imagesCapable && canUpload ? (paste) => void images.attachImage(paste) : undefined
        }
        isAttaching={images.isAttaching}
        onMicPress={context?.onMicPress}
        micActive={context?.micActive}
        micStarting={context?.micStarting}
        micProcessing={context?.micProcessing}
        dictationMode={context?.dictationMode}
        onMicPressIn={context?.onMicPressIn}
        onMicPressOut={context?.onMicPressOut}
      />
    </View>
  )
}
