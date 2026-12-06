import { use, useRef, useState } from 'react'
import { StyleSheet, type HostInstance } from 'react-native'
import {
  Copy,
  CircleX,
  ExternalLink,
  MoreHorizontal,
  Sparkles,
  SquareTerminal
} from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { triggerError } from '../../../../platform/haptics/haptics'
import type { PRCheckDetail } from '../../../../../../src/shared/github/checks/check-types'
import type { ActionSheetAction } from '../../../../components/sheets/ActionSheetModal'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { cn, MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { IconButton } from '../../../../ui/components/IconButton'
import { ListRowSeparatorContext } from '../../../../ui/components/ListRow'
import { Menu } from '../../../../ui/components/Menu'
import { Spinner } from '../../../../ui/components/Progress'
import { Icon } from '../../../../ui/icon'
import { pressScaleStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { PRCheckDetailView, type DetailEntry } from './PRCheckDetail'
import { presentCheckDetail } from './pr-check-detail-content'

// ListRow's 16 inset, the 24 status slot and 12: where the name, the detail and the hairline start.
const TEXT_INSET = 52

// A failing check shows its error under its name and offers the two actions that settle it; the rest sit in ⋯.
export function PrCheckFailureRow({
  check,
  entry,
  initiallyOpen,
  onOpen,
  actionable,
  fixLabel,
  onFix,
  fixBusy,
  fixAvailable,
  fixShown
}: {
  check: PRCheckDetail
  entry: DetailEntry | undefined
  initiallyOpen: boolean
  onOpen: () => void
  actionable: boolean
  fixLabel: string
  onFix: () => void
  fixBusy: boolean
  fixAvailable: boolean
  /** False when the host is too old to start agents; the list says so once at its end. */
  fixShown: boolean
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const separator = use(ListRowSeparatorContext)
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const [open, setOpen] = useState(initiallyOpen)
  const [showLog, setShowLog] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const menuRef = useRef<HostInstance>(null)
  const details = entry?.status === 'loaded' ? entry.details : null
  const content = details ? presentCheckDetail(details, t) : null
  const annotation = content?.annotations[0] ?? null
  const step = content?.jobs[0]?.failedSteps[0] ?? null
  const fallbackLine = step?.name ?? content?.summaryLines[1] ?? null
  const isCancelled = check.conclusion === 'cancelled'
  const errorText = annotation
    ? [annotation.locator, annotation.title, annotation.message].filter(Boolean).join('\n')
    : fallbackLine
  const duration = details ? checkDuration(details.startedAt, details.completedAt, t) : null
  const menuGroups: ActionSheetAction[][] = [
    [
      {
        label:
          open && showLog
            ? t('pullRequest.screens.hideLog', 'Hide log')
            : t('pullRequest.screens.viewLog', 'View log'),
        icon: SquareTerminal,
        onPress: () => {
          if (open && showLog) {
            setShowLog(false)
            return
          }
          onOpen()
          setOpen(true)
          setShowLog(true)
        }
      },
      ...(errorText
        ? [
            {
              label: t('pullRequest.screens.copyError', 'Copy error'),
              icon: Copy,
              onPress: () => {
                setCopyFailed(false)
                // Copy is silent; only a failure buzzes.
                void clipboard.writeText(errorText).then(undefined, () => {
                  triggerError()
                  setOpen(true)
                  setCopyFailed(true)
                })
              }
            }
          ]
        : []),
      ...(check.url
        ? [
            {
              label: t('pullRequest.screens.openOnGitHub', 'Open on GitHub'),
              icon: ExternalLink,
              onPress: () => check.url && openExternalLink(check.url)
            }
          ]
        : [])
    ]
  ]
  const codeTone = (failure: boolean) => (failure ? 'danger' : 'muted')
  return (
    <View className="gap-2 px-4 py-3">
      <View className="flex-row items-center gap-2">
        <Pressable
          className="flex-1"
          onPress={() => {
            if (!open) {
              onOpen()
            }
            setOpen((value) => !value)
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={check.name}
        >
          {({ pressed }) => (
            <MotionSurface
              className="flex-row items-center gap-3"
              style={pressScaleStyle(pressed, reduceMotion)}
            >
              <View className="w-6 items-center">
                <Icon
                  icon={CircleX}
                  size={20}
                  color={isCancelled ? colors.mutedForeground : colors.dangerText}
                />
              </View>
              <View className="min-w-0 flex-1">
                <Text variant="headline" numberOfLines={1}>
                  {check.name}
                </Text>
                <Text variant="subhead" tone="muted" numberOfLines={1}>
                  {isCancelled
                    ? t('pullRequest.checkStatus.cancelled', 'Cancelled')
                    : duration
                      ? t('pullRequest.screens.failedAfter', 'Failed after {{duration}}', {
                          duration
                        })
                      : t('pullRequest.screens.failed', 'Failed')}
                </Text>
              </View>
            </MotionSurface>
          )}
        </Pressable>
        {/* The glyph sits on the row's content edge; the menu anchors to this host view. */}
        <View ref={menuRef} collapsable={false} className="-mr-2.5">
          <IconButton
            icon={MoreHorizontal}
            onPress={() => setMenuOpen(true)}
            accessibilityLabel={t('pullRequest.screens.checkActions', 'More for {{name}}', {
              name: check.name
            })}
          />
        </View>
      </View>
      {open ? (
        <View className="ml-9 gap-3">
          {!entry || entry.status === 'loading' ? (
            <View className="self-start">
              <Spinner />
            </View>
          ) : entry.status === 'error' ? (
            <Text variant="body" tone="muted">
              {entry.message}
            </Text>
          ) : annotation ? (
            <View
              className={cn(
                'gap-0.5 border-l-2 py-0.5 pl-3',
                isCancelled ? 'border-muted-foreground' : 'border-danger'
              )}
            >
              <Text variant="mono" tone="faint" numberOfLines={1}>
                {annotation.locator}
              </Text>
              {annotation.title ? <Text variant="mono">{annotation.title}</Text> : null}
              <Text
                variant="mono"
                tone={codeTone(!(isCancelled && annotation.level !== 'failure'))}
                numberOfLines={6}
              >
                {annotation.message}
              </Text>
            </View>
          ) : fallbackLine ? (
            <View
              className={cn(
                'gap-0.5 border-l-2 py-0.5 pl-3',
                isCancelled ? 'border-muted-foreground' : 'border-danger'
              )}
            >
              <Text
                variant="mono"
                tone={isCancelled && step && step.state !== 'cancelled' ? 'danger' : 'foreground'}
              >
                {fallbackLine}
              </Text>
            </View>
          ) : null}
          {actionable && fixShown ? (
            <View className="items-start">
              <Button
                label={fixLabel}
                icon={Sparkles}
                loading={fixBusy}
                disabled={!fixAvailable}
                onPress={onFix}
              />
            </View>
          ) : null}
          {copyFailed ? (
            <Text variant="footnote" tone="danger">
              {t('pullRequest.screens.copyErrorFailed', 'Could not copy the error.')}
            </Text>
          ) : null}
          {showLog ? <PRCheckDetailView entry={entry} /> : null}
        </View>
      ) : null}
      {separator ? (
        <View
          pointerEvents="none"
          className="absolute right-0 bottom-0 bg-separator"
          style={{ left: TEXT_INSET, height: StyleSheet.hairlineWidth }}
        />
      ) : null}
      <Menu
        visible={menuOpen}
        anchorRef={menuRef}
        groups={menuGroups}
        onClose={() => setMenuOpen(false)}
      />
    </View>
  )
}

function checkDuration(
  startedAt: string | null,
  completedAt: string | null,
  t: Translate
): string | null {
  const start = startedAt ? Date.parse(startedAt) : Number.NaN
  const end = completedAt ? Date.parse(completedAt) : Number.NaN
  const seconds = Math.round((end - start) / 1000)
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null
  }
  if (seconds < 60) {
    return t('pullRequest.screens.durationSeconds', '{{seconds}}s', { seconds })
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return t('pullRequest.screens.durationMinutes', '{{minutes}}m {{seconds}}s', {
      minutes,
      seconds: seconds % 60
    })
  }
  return t('pullRequest.screens.durationHours', '{{hours}}h {{minutes}}m', {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60
  })
}
