import {
  AUTO_AUTO_COMPACT_WINDOW,
  autoCompactWindowTokens,
  DEFAULT_AUTO_COMPACT_WINDOW
} from '../../../../../../src/shared/agent-session/options/auto-compact-window'
import {
  AUTO_COMPACT_WINDOW_STOPS,
  autoCompactWindowAlreadyFull,
  autoCompactWindowSizeLabel
} from '../../../../../../src/shared/native-chat/auto-compact-window-choice'
import { formatContextTokenCount } from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import { ListGroup, ListRow, SectionHeader } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { SessionOptionCaption } from '../../input/session-options/MobileNativeChatSessionOptionRows'
import {
  MobileNativeChatContextSection,
  type MobileNativeChatContext
} from './MobileNativeChatContextUsage'
import type { MobileStructuredAutoCompactWindow } from '../../input/session-options/use-mobile-structured-auto-compact-window'

/** The Context page: what fills the chat's context, then its auto-compact window. */
export function MobileNativeChatContextPage({
  context,
  window,
  busy,
  onClose
}: {
  context: MobileNativeChatContext | null | undefined
  window: MobileStructuredAutoCompactWindow | null | undefined
  busy: boolean
  onClose: () => void
}): React.JSX.Element {
  const usage = context?.usage ?? null
  return (
    <>
      <MobileNativeChatContextSection
        usage={usage}
        onCompact={context?.onCompact}
        onClose={onClose}
      />
      {window ? (
        <MobileNativeChatAutoCompactWindowSection
          window={window}
          usedTokens={usage?.usedTokens ?? null}
          busy={busy}
        />
      ) : null}
    </>
  )
}

/** The sizes: Claude's default, the offered stops, and a size set elsewhere in its place among them. */
function MobileNativeChatAutoCompactWindowSection({
  window,
  usedTokens,
  busy
}: {
  window: MobileStructuredAutoCompactWindow
  usedTokens: number | null
  busy: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { value, blocked, save } = window
  const disabled = busy || window.pending || blocked !== null
  const saved = autoCompactWindowTokens(value)
  const sizes = [...new Set([...AUTO_COMPACT_WINDOW_STOPS, ...(saved === null ? [] : [saved])])]
    .toSorted((left, right) => left - right)
    .map(String)
  const choices = [
    {
      value: DEFAULT_AUTO_COMPACT_WINDOW,
      label: t('chat.autoCompactWindow.default', 'Follow Claude default')
    },
    ...(value === AUTO_AUTO_COMPACT_WINDOW
      ? [{ value, label: t('chat.autoCompactWindow.auto', 'Auto') }]
      : []),
    ...sizes.map((size) => ({ value: size, label: autoCompactWindowSizeLabel(size) ?? size }))
  ]
  const title = t('chat.autoCompactWindow.title', 'Auto-compact window')
  return (
    <>
      <SectionHeader title={title} accessibilityLabel={title} />
      <ListGroup>
        {choices.map((choice) => (
          <ListRow
            key={choice.value}
            title={choice.label}
            // The environment's size runs, not the saved one.
            selected={choice.value === value && blocked !== 'environment'}
            disabled={disabled}
            onPress={() => save(choice.value)}
          />
        ))}
      </ListGroup>
      {blocked === 'environment' ? (
        <SessionOptionCaption>
          {t(
            'chat.autoCompactWindow.environmentOverride',
            'Set by CLAUDE_CODE_AUTO_COMPACT_WINDOW on the computer running this chat.'
          )}
        </SessionOptionCaption>
      ) : (
        <>
          {usedTokens !== null && autoCompactWindowAlreadyFull(value, usedTokens) ? (
            <SessionOptionCaption warning>
              {t(
                'chat.autoCompactWindow.alreadyFull',
                'This chat already uses {{used}} tokens, so Claude will compact it on your next message.',
                { used: formatContextTokenCount(usedTokens) }
              )}
            </SessionOptionCaption>
          ) : null}
          <SessionOptionCaption>
            {blocked === 'offline'
              ? t('common.offline.waiting', 'Waiting for host')
              : t(
                  'chat.autoCompactWindow.hint',
                  'Applies from your next message, in this chat only.'
                )}
          </SessionOptionCaption>
        </>
      )}
    </>
  )
}
