import { useMemo, useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { AlertTriangle } from 'lucide-react-native'
import { approvalDetailPreview } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { readShellApprovalDetail } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import {
  isPlanApprovalSubject,
  isUrlApprovalSubject
} from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import {
  readNativeChatApprovalChange,
  type NativeChatApprovalChange,
  repeatsApprovalChangeFile
} from '#shared/native-chat/input/native-chat-approval-change'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useLargeSystemText } from '../../../../theme/use-large-system-text'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatMarkdown } from '../../transcript/message-content/MobileNativeChatMarkdown'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import { MobileNativeChatPermissionChange } from './MobileNativeChatPermissionChange'
import { MobileNativeChatUrlTarget } from './MobileNativeChatUrlRequest'

const MIN_TOUCH_TARGET = 44

function exceedsLines(text: string, maxLines: number, charsPerLine: number): boolean {
  return text.length > maxLines * charsPerLine || text.split('\n').length > maxLines
}

export function MobileNativeChatPermissionContext({
  permission,
  newerSubject,
  onOpenWorker,
  note
}: {
  permission: MobileChatPermission
  newerSubject: boolean
  onOpenWorker?: () => void
  note?: ReactNode
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const largeText = useLargeSystemText()
  const [reasonOpen, setReasonOpen] = useState(false)
  const neededPath = permission.blockedPath?.trim() || null
  const { detail, toolName, description } = permission
  const shell = useMemo(
    () => (detail ? readShellApprovalDetail(detail, toolName, description) : null),
    [detail, toolName, description]
  )
  const change = useMemo(
    () => (detail && !shell ? readNativeChatApprovalChange(detail) : null),
    [detail, shell]
  )
  if (
    !permission.description &&
    !permission.decisionReason &&
    !neededPath &&
    !permission.subject &&
    !permission.detail &&
    !onOpenWorker &&
    !note
  ) {
    return null
  }
  const reason = permission.decisionReason
  const reasonLong = reason ? exceedsLines(reason, 2, largeText ? 30 : 40) : false
  return (
    <View testID="native-chat-approval-content" style={styles.content}>
      {description && !repeatsApprovalChangeFile(description, change) ? (
        <Text style={styles.description}>{description}</Text>
      ) : null}
      {isPlanApprovalSubject(permission.subject) ? (
        <View>
          <MobileNativeChatMarkdown content={permission.subject.text} />
          {permission.subject.filePath ? (
            <Text style={styles.planFile}>
              {t('chat.permission.planFile', 'Plan file: {{filePath}}', {
                filePath: permission.subject.filePath
              })}
            </Text>
          ) : null}
        </View>
      ) : isUrlApprovalSubject(permission.subject) ? (
        <MobileNativeChatUrlTarget url={permission.subject.url} />
      ) : detail ? (
        <MobileNativeChatPermissionDetail detail={detail} shell={shell} change={change} />
      ) : null}
      {neededPath ? (
        <Text testID="native-chat-approval-needs-access" style={styles.description}>
          <Text style={styles.lineLabel}>
            {t('chat.permission.needsAccessTo', 'Needs access to: ')}
          </Text>
          {neededPath}
        </Text>
      ) : null}
      {reason ? (
        <View testID="native-chat-approval-reason">
          <View style={styles.reasonRow}>
            <AlertTriangle
              size={14}
              color={colors.statusAmberText}
              strokeWidth={2.2}
              style={styles.reasonIcon}
            />
            <Text
              style={styles.reasonText}
              numberOfLines={!reasonOpen && reasonLong ? 2 : undefined}
            >
              {reason}
            </Text>
          </View>
          {reasonLong || reasonOpen ? (
            <Pressable
              testID="approval-reason-toggle"
              accessibilityRole="button"
              accessibilityLabel={
                reasonOpen
                  ? t('chat.permission.showLessReason', 'Show less of reason')
                  : t('chat.permission.showMoreReason', 'Show full reason')
              }
              accessibilityState={{ expanded: reasonOpen }}
              aria-expanded={reasonOpen}
              onPress={() => setReasonOpen((open) => !open)}
              style={({ pressed }) => [
                styles.disclosureButton,
                styles.reasonDisclosure,
                pressed && pressedStyle
              ]}
            >
              <Text style={styles.disclosureText}>
                {reasonOpen
                  ? t('chat.permission.showLess', 'Less')
                  : t('chat.permission.showMore', 'More')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {note ? <View>{note}</View> : null}
      {onOpenWorker ? (
        <Pressable
          accessibilityRole="button"
          onPress={onOpenWorker}
          style={({ pressed }) => [styles.disclosureButton, pressed && pressedStyle]}
        >
          <Text style={styles.openWorker}>
            {t('chat.workerApproval.openWorker', 'Open worker')}
          </Text>
        </Pressable>
      ) : null}
      {newerSubject ? (
        <Text testID="native-chat-approval-needs-newer-orca" style={styles.description}>
          {t('chat.permission.newerVersionRequired', 'This request needs a newer version of Orca.')}
        </Text>
      ) : null}
    </View>
  )
}

function MobileNativeChatPermissionDetail({
  detail,
  shell,
  change
}: {
  detail: string
  shell: ReturnType<typeof readShellApprovalDetail>
  /** The change the detail writes, previewed until Show all opens it. */
  change: NativeChatApprovalChange | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const largeText = useLargeSystemText()
  const [expanded, setExpanded] = useState(false)
  const text = shell?.command ?? detail
  const preview = approvalDetailPreview(text)
  // Allow grants the sandbox opt-out too, so it never waits behind Show all (the reader writes it first).
  const unsandboxed =
    shell?.otherArguments?.startsWith('{"dangerouslyDisableSandbox":true') === true
  const otherArguments = expanded || unsandboxed ? shell?.otherArguments : null
  const hasMore =
    expanded ||
    change !== null ||
    preview !== text ||
    exceedsLines(text, 3, largeText ? 28 : 36) ||
    (Boolean(shell?.otherArguments) && !unsandboxed)
  return (
    <>
      <View
        testID="native-chat-approval-command"
        style={[styles.codeBox, hasMore && styles.codeBoxWithDisclosure]}
      >
        {change && !expanded ? (
          <MobileNativeChatPermissionChange change={change} />
        ) : (
          <Text selectable style={styles.code} numberOfLines={!expanded && hasMore ? 3 : undefined}>
            {expanded ? text : preview}
          </Text>
        )}
        {hasMore ? (
          <Pressable
            testID="approval-command-toggle"
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            aria-expanded={expanded}
            onPress={() => setExpanded((open) => !open)}
            style={({ pressed }) => [
              styles.disclosureButton,
              styles.codeDisclosure,
              pressed && pressedStyle
            ]}
          >
            <Text style={styles.disclosureText}>
              {expanded
                ? t('chat.permission.showLess', 'Less')
                : t('chat.permission.showAll', 'Show all')}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {otherArguments ? (
        <Text selectable style={styles.otherArguments}>
          {otherArguments}
        </Text>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { gap: spacing.sm },
  description: { ...type.rowSubtitle, color: colors.answerCardTextSecondary },
  lineLabel: { color: colors.textPrimary, fontWeight: '600' },
  codeBox: {
    paddingVertical: 10,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.answerCardInset
  },
  codeBoxWithDisclosure: { paddingBottom: 0 },
  code: { ...type.codeDense, color: colors.textPrimary },
  otherArguments: { ...type.codeDense, color: colors.textMuted },
  planFile: { ...type.codeDense, marginTop: spacing.sm, color: colors.textSecondary },
  reasonRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xsm },
  reasonIcon: { marginTop: 2, flexShrink: 0 },
  reasonText: { ...type.rowSubtitle, flex: 1, minWidth: 0, color: colors.statusAmberText },
  disclosureButton: {
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'flex-start',
    alignSelf: 'flex-start'
  },
  codeDisclosure: { marginTop: -6 },
  reasonDisclosure: { marginTop: -10, marginBottom: -8 },
  disclosureText: { ...type.buttonCompact, color: colors.answerCardTextSecondary },
  openWorker: { ...type.buttonCompact, color: colors.textPrimary }
}))
