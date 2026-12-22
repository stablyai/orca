import { HostContextPill } from '../worktree/row-presentation/HostContextPill'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import { useSharedNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { BotFace } from './BotFace'
import type { MobileBotGroupRowFacts } from './host-bot-row-facts'
import { mobileBotGroupLine } from './mobile-bot-row-line'
import { MobileBotFaceStack } from './MobileBotFaceStack'
import { MobileBotRowView } from './MobileBotRowView'

/** A group in the Bots list: its members' faces, then the room's newest post. */
export function MobileBotGroupRow({
  item,
  facts,
  isReadOnly,
  divider = false,
  onPress,
  onLongPress
}: {
  item: Worktree
  facts: MobileBotGroupRowFacts
  isReadOnly: boolean
  divider?: boolean
  onPress: () => void
  onLongPress?: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const now = useSharedNow(30_000)
  const line = mobileBotGroupLine(facts.group, facts.members.length, t)
  const down = facts.host?.word !== undefined
  return (
    <MobileBotRowView
      avatar={
        <BotFace
          state={
            down
              ? 'asleep'
              : facts.dot === 'permission'
                ? 'ask'
                : facts.dot === 'working'
                  ? 'work'
                  : item.unread
                    ? 'new'
                    : 'idle'
          }
          size="row"
          surface={colors.bgBase}
        >
          {(size) => (
            <MobileBotFaceStack faces={facts.members} slot={size} ringColor={colors.bgBase} />
          )}
        </BotFace>
      }
      title={item.displayName}
      pinned={facts.group.pinnedAt !== undefined}
      unread={item.unread}
      preview={down ? '' : line.text}
      accessibilityContext={[facts.host?.label, facts.host?.word].filter(Boolean).join(', ')}
      previewLeading={
        facts.host ? (
          <HostContextPill
            hostId={facts.host.id}
            label={facts.host.label}
            healthLabel={facts.host.word}
          />
        ) : null
      }
      age={down || line.at === null ? null : formatTimeAgo(line.at, now, t)}
      active={item.isActive}
      dimmed={down}
      divider={divider}
      disabled={isReadOnly}
      onPress={onPress}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress()
            }
          : undefined
      }
    />
  )
}
