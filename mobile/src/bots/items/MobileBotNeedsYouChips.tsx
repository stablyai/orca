// The chips under a Needs you row, from the title's start to the trailing edge, plus the bound
// consent context (reason, path, command/detail) rendered directly above approval chips.
import { useState } from 'react'
import { ChevronDown } from 'lucide-react-native'
import { approvalBlockedPathToShow } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-blocked-path'
import { approvalDetailPreview } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { readShellApprovalDetail } from '../../../../src/shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { FilterChip } from '../../components/nav-bar/FilterChip'
import { LIST_LEADING_INSET } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, Text as InlineText, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { NeedsYouAnswer } from './needs-you-held-answers'

// Lines up with the Needs you row's text, after its leading glyph.
export const UNDER_ROW_TEXT = { paddingLeft: LIST_LEADING_INSET }

/** What a row's answers take: its title, for each chip's spoken label, and how an answer is held. */
export type RowAnswers = { title: string; disabled: boolean; answer: NeedsYouAnswer }

export type Choice = { key?: string; label: string; quiet?: boolean; onPress: () => void }

export type InlineApprovalConsent = {
  toolName?: string
  description?: string
  decisionReason?: string
  blockedPath?: string
  detail?: string
}

export const sent = (t: Translate, label: string): string =>
  t('bots.needs.sent', 'Sent “{{answer}}”', { answer: label })

export const somethingWrong = (t: Translate): string =>
  t('common.loadError.generic', 'Something went wrong. Try again.')

/** Request-bound approval context drawn directly above inline approval chips, matching the full card. */
export function NeedsYouApprovalContext({ consent }: { consent: InlineApprovalConsent }) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const shell = consent.detail
    ? readShellApprovalDetail(consent.detail, consent.toolName, consent.description)
    : null
  const text = shell?.command ?? consent.detail
  const preview = text ? approvalDetailPreview(text) : undefined
  // Allow grants the sandbox opt-out too, so it never waits behind Details.
  const unsandboxed =
    shell?.otherArguments?.startsWith('{"dangerouslyDisableSandbox":true') === true
  const otherArguments = expanded || unsandboxed ? shell?.otherArguments : null
  // While otherArguments is collapsed, do not treat it as already displaying blockedPath.
  const neededPath = approvalBlockedPathToShow(
    shell && !otherArguments ? { ...consent, toolName: undefined, detail: preview } : consent
  )
  const hasMore = preview !== text || (Boolean(shell?.otherArguments) && !unsandboxed)
  if (!consent.description && !consent.decisionReason && !neededPath && !text && !otherArguments) {
    return null
  }
  return (
    <View testID="needs-you-approval-context" className="gap-2 pr-4 pb-2" style={UNDER_ROW_TEXT}>
      {consent.description ? (
        <Text variant="subhead" tone="muted">
          {consent.description}
        </Text>
      ) : null}
      {consent.decisionReason ? (
        <Text variant="subhead" tone="muted">
          <InlineText className="font-semibold text-foreground">
            {t('chat.permission.reason', 'Reason: ')}
          </InlineText>
          {consent.decisionReason}
        </Text>
      ) : null}
      {neededPath ? (
        <Text variant="subhead" tone="muted">
          <InlineText className="font-semibold text-foreground">
            {t('chat.permission.needsAccessTo', 'Needs access to: ')}
          </InlineText>
          {neededPath}
        </Text>
      ) : null}
      {text ? (
        <View className="rounded-md bg-fill px-2 py-1">
          <Text variant="mono" selectable>
            {expanded ? text : preview}
          </Text>
        </View>
      ) : null}
      {otherArguments ? (
        <Text variant="mono" tone="muted" selectable>
          {otherArguments}
        </Text>
      ) : null}
      {hasMore ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((open) => !open)}
          hitSlop={8}
          className="self-start"
        >
          {({ pressed }) => (
            <MotionSurface
              className="flex-row items-center gap-1"
              style={pressScaleStyle(pressed, reduceMotion)}
            >
              <Text variant="footnote" weight="semibold" tone="muted">
                {expanded
                  ? t('common.hideDetails', 'Hide details')
                  : t('common.details', 'Details')}
              </Text>
              <View className={expanded ? 'rotate-180' : undefined}>
                <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
              </View>
            </MotionSurface>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

/** Quiet ones (Other…, Deny, Decline) go last, as text alone. With `onOpen`, a quiet Other… after the
 *  choices, or Answer… alone, opens the ask. */
export function NeedsYouChips({
  choices,
  onOpen,
  title,
  disabled
}: Omit<RowAnswers, 'answer'> & { choices: readonly Choice[]; onOpen?: () => void }) {
  const t = useMobileTranslation()
  const tagged = choices.map((choice, index) => ({
    ...choice,
    chipKey: `choice:${choice.key ?? index}:${choice.label}`
  }))
  const all = [...tagged.filter((c) => !c.quiet), ...tagged.filter((c) => c.quiet)]
  if (onOpen) {
    const label =
      choices.length > 0 ? t('chat.ask.other', 'Other…') : t('bots.needs.answer', 'Answer…')
    all.push({ chipKey: 'open', label, quiet: true, onPress: onOpen })
  }
  return (
    // Each pill's 44 pt touch box already spaces it from the row's last line.
    <View className="-mt-2 flex-row flex-wrap gap-x-2 pr-4 pb-1" style={UNDER_ROW_TEXT}>
      {all.map((choice) => (
        <FilterChip
          key={choice.chipKey}
          label={choice.label}
          variant={choice.quiet ? 'quiet' : 'answer'}
          disabled={disabled}
          accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
            action: choice.label,
            title
          })}
          onPress={choice.onPress}
        />
      ))}
    </View>
  )
}
