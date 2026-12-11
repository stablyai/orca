import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsSection } from '../settings/settings-screen-frame'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { RunBoard } from '../../../src/shared/cloud-bots/cloud-bots-board-wire'
import { mergeStateLabel, summarizeBoard, taskStateLabel } from './cloud-bots-display'

/**
 * The swarm board, read-only: how far the tasks got, how many workers run, what is blocked, the
 * integration step, and the pull request and merge. Watching and steering it is the desktop's.
 */
export function CloudBotBoardSummary(props: { board: RunBoard }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const summary = summarizeBoard(props.board)
  if (summary.total === 0) {
    return null
  }
  return (
    <SettingsSection title={t('cloudBots.board.title', 'Progress')}>
      <ListRow
        key="tasks"
        title={t('cloudBots.board.tasks', '{{done}} of {{total}} tasks done', {
          done: summary.done,
          total: summary.total
        })}
        subtitle={t(
          'cloudBots.board.taskCounts',
          '{{running}} running · {{waiting}} waiting · {{failed}} failed',
          { running: summary.running, waiting: summary.waiting, failed: summary.failed }
        )}
      />
      <ListRow
        key="workers"
        title={t('cloudBots.board.workers', 'Workers')}
        value={t('cloudBots.board.workerCounts', '{{active}} of {{max}} busy, {{queued}} queued', {
          active: summary.workers.active,
          max: summary.workers.max,
          queued: summary.workers.queued
        })}
      />
      {summary.blocked.map((task) => (
        <ListRow
          key={`blocked-${task.taskKey}`}
          title={task.title}
          subtitle={task.reason ?? t('cloudBots.board.blocked', 'Blocked')}
          subtitleColor={colors.statusAmber}
        />
      ))}
      {summary.integration ? (
        <ListRow
          key="integration"
          title={t('cloudBots.board.integration', 'Combine the work')}
          value={taskStateLabel(summary.integration.state, t)}
        />
      ) : null}
      {summary.merge ? (
        <ListRow
          key="merge"
          title={mergeStateLabel(summary.merge.state, t)}
          {...(summary.merge.blockers.length > 0
            ? { subtitle: summary.merge.blockers.join(', ') }
            : {})}
        />
      ) : null}
    </SettingsSection>
  )
}
