import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  TEXT_ATTACHMENT_HOST_UPDATE_ERROR,
  useMobileChatAttachmentReader,
  useStableMobileChatAttachmentReader
} from './mobile-chat-attachment-read'
import { useState, useEffect, useCallback } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { AttachmentTextScrollView } from './AttachmentTextScrollView'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { createAttachmentTextPreviewHook } from '../../../../src/shared/attachment-text/use-attachment-text-preview'
import { chatTextAttachmentName } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../src/shared/mobile-bridge/mobile-bridge-frame-bytes'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { chatAttachmentPreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { pressedStyle } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useRetryOnReadyResource } from '../preview/use-mobile-file-preview-load'

const useAttachmentTextPreview = createAttachmentTextPreviewHook({
  useState,
  useEffect,
  useCallback
})

export function MobileChatAttachmentPreview({ params }: { params: MobileFilePreviewRouteParams }) {
  const styles = useThemedStyles(chatAttachmentPreviewStylesSheet)
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { client, state } = useWorkspaceClient(params.hostId)
  const router = useWorkspaceRouteHandoff()
  const clipboard = useClipboardWriter()
  const path = params.absolutePath ?? ''
  const read = useMobileChatAttachmentReader(client, state)
  const stableRead = useStableMobileChatAttachmentReader(read)
  const { source, revision, busy, error, setError, setBusy, demand, retry } =
    useAttachmentTextPreview(path, stableRead)
  useRetryOnReadyResource(
    client !== null && state === 'connected' ? read : null,
    revision > 0 && error === '',
    retry
  )
  // Reserve envelope space, then validate actual JSON escaping before publishing to the phone clipboard.
  const smallCopy = source.size !== null && source.size + 4096 <= MOBILE_BRIDGE_MAX_FRAME_BYTES
  const copy = async () => {
    setError('')
    if (source.disposed) {
      return
    }
    setBusy(true)
    try {
      const text = await source.copyText()
      if (exceedsAttachmentClipboardFrame(text)) {
        throw new Error('Full Copy for this attachment needs the upcoming phone update.')
      }
      source.assertCurrent()
      await clipboard.writeText(text)
    } catch (cause) {
      if (!source.disposed) {
        setError(cause instanceof Error ? cause.message : 'Unable to copy attachment. Try again.')
      }
    } finally {
      if (!source.disposed) {
        setBusy(false)
      }
    }
  }

  const action = (label: string, disabled: boolean, onActivate: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onActivate}
      style={({ pressed }) => [
        styles.backButton,
        disabled && styles.saveButtonDisabled,
        pressed && pressedStyle
      ]}
    >
      <Text style={styles.meta}>{label}</Text>
    </Pressable>
  )
  return (
    <SafeAreaView edges={['bottom']} style={styles.container}>
      {/* The file preview's bar: back, then the attachment's name with its size under it. */}
      <SafeAreaView edges={['top']} style={styles.header}>
        <NavBar
          leading={
            <NavBarButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={() => {
                source.dispose()
                router.back()
              }}
            />
          }
          title={chatTextAttachmentName(
            path,
            t('chat.textAttachmentPreview.pastedText', 'Pasted text')
          )}
          subtitle={
            source.size === null
              ? t('chat.textAttachmentPreview.textAttachment', 'Text attachment')
              : t('chat.textAttachmentPreview.byteSize', '{{size}} bytes', {
                  size: source.size.toLocaleString(locale)
                })
          }
        />
      </SafeAreaView>
      <View style={styles.topBar}>
        {action(t('common.copy', 'Copy'), busy || !smallCopy, () => void copy())}
        {action(t('common.save', 'Save'), true, () => {})}
        {action(t('common.retry', 'Retry'), busy, retry)}
      </View>
      <Text style={styles.meta}>
        {smallCopy
          ? t('chat.textAttachmentPreview.saveUpdate', 'Save will be available in a phone update.')
          : t(
              'chat.textAttachmentPreview.fullCopySaveUpdate',
              'Full Copy and Save for this attachment will be available in a phone update.'
            )}
      </Text>
      {error === TEXT_ATTACHMENT_HOST_UPDATE_ERROR ? (
        // Announced as the error line was, so a screen reader hears why the attachment stayed empty.
        <View accessibilityRole="alert">
          <HostUpdateNotice
            variant="row"
            hostId={params.hostId}
            feature={t(
              'chat.textAttachmentPreview.hostUpdateFeature',
              'Text attachments need a newer version.'
            )}
          />
        </View>
      ) : error ? (
        <Text accessibilityRole="alert" style={styles.errorText}>
          {formatAttachmentPreviewError(error, t)}
        </Text>
      ) : null}
      <AttachmentTextScrollView source={source} revision={revision} demand={demand} />
    </SafeAreaView>
  )
}

export function exceedsAttachmentClipboardFrame(text: string): boolean {
  const budget = MOBILE_BRIDGE_MAX_FRAME_BYTES - 4096
  // JSON escapes a UTF-16 unit to at most six bytes.
  if (text.length * 6 + '{"value":""}'.length <= budget) {
    return false
  }
  return new TextEncoder().encode(JSON.stringify({ value: text })).length > budget
}

export function formatAttachmentPreviewError(message: string, t: Translate): string {
  switch (message) {
    case 'Attachment changed while it was loading.':
      return t('chat.attachmentPreview.changed', 'Attachment changed while it was loading.')
    case 'Unreadable attachment reply. Try again.':
      return t(
        'chat.textAttachmentPreview.unreadableReply',
        'Unreadable attachment reply. Try again.'
      )
    case 'Attachment changed or its reply was incomplete. Close it and try again.':
      return t(
        'chat.textAttachmentPreview.incompleteReply',
        'Attachment changed or its reply was incomplete. Close it and try again.'
      )
    case 'This file cannot be previewed as text. Save it to open it in another app.':
      return t(
        'chat.textAttachmentPreview.notText',
        'This file cannot be previewed as text. Save it to open it in another app.'
      )
    case 'Unable to open attachment. Try again.':
      return t('chat.textAttachmentPreview.openFailed', 'Unable to open attachment. Try again.')
    case 'This file is too large to copy. Save it instead.':
      return t(
        'chat.textAttachmentPreview.copyTooLarge',
        'This file is too large to copy. Save it instead.'
      )
    case 'Connection changed. Retry to reopen the attachment.':
      return t(
        'chat.textAttachmentPreview.connectionChanged',
        'Connection changed. Retry to reopen the attachment.'
      )
    case 'The attachment host changed. Close it and reopen it.':
      return t(
        'chat.textAttachmentPreview.hostChanged',
        'The attachment host changed. Close it and reopen it.'
      )
    case 'Unable to read this attachment. Reconnect and try again. The file may have been removed or changed.':
      return t(
        'chat.textAttachmentPreview.readFailed',
        'Unable to read this attachment. Reconnect and try again. The file may have been removed or changed.'
      )
    case 'Full Copy for this attachment needs the upcoming phone update.':
      return t(
        'chat.textAttachmentPreview.copyFrame',
        'Full Copy for this attachment needs the upcoming phone update.'
      )
    case 'Unable to copy attachment. Try again.':
      return t('chat.textAttachmentPreview.copyFailed', 'Unable to copy attachment. Try again.')
    default:
      return message
  }
}
