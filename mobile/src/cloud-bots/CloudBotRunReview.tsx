import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsEmptyRow, SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { NeedsYouItem } from '../../../src/shared/cloud-bots/cloud-bots-conversation-wire'
import type { CloudEnrollment } from '../cloud/cloud-device-identity'
import { CloudBotReviewDecisions } from './CloudBotReviewDecisions'
import { cloudBotsFailureOf } from './cloud-bots-gateway'
import { failureMessage, failureState } from './cloud-bots-display'
import { patchLines, pendingApprovalFor, type ReviewDiff } from './cloud-bots-review'
import { cloudBotsKeys, useCloudBotsRequest } from './use-cloud-bots'

// A task's changes on the phone before anything is published: the broker's diff (from GitHub
// objects, never the worker's upload), one row per file with its patch a tap away, and the publish
// approval's decisions when the server says this person may decide. A decision is bound to the head
// and diff on screen; if either moved, the phone asks for a reload before approving anything unseen.

type Task = { taskKey: string; title: string }

function FilePatch({ patch }: { patch: string | undefined }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  if (!patch) {
    return (
      <SettingsNote>
        {t('cloudBots.review.noPatch', 'No text changes to show (binary or too large).')}
      </SettingsNote>
    )
  }
  const { lines, more } = patchLines(patch)
  return (
    <View style={styles.patch}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View>
          {lines.map((line, index) => (
            <Text key={index} style={[styles.line, line.kind !== 'context' && styles[line.kind]]}>
              {line.text || ' '}
            </Text>
          ))}
        </View>
      </ScrollView>
      {more > 0 ? (
        <SettingsNote>
          {t(
            'cloudBots.review.moreLines',
            '{{count}} more lines in the desktop app or on the PR.',
            {
              count: more
            }
          )}
        </SettingsNote>
      ) : null}
    </View>
  )
}

function DiffFiles({ diff }: { diff: ReviewDiff }) {
  const t = useMobileTranslation()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const toggle = (path: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(path)) {
        next.add(path)
      }
      return next
    })
  return (
    <>
      <ListRow
        key="summary"
        title={t('cloudBots.review.filesChanged', 'Files changed: {{count}}', {
          count: diff.filesChanged
        })}
        value={`+${diff.files.reduce((sum, file) => sum + file.additions, 0)} −${diff.files.reduce((sum, file) => sum + file.deletions, 0)}`}
      />
      {diff.files.map((file) => (
        <View key={file.path}>
          <ListRow
            title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
            titleEllipsis="middle"
            value={`+${file.additions} −${file.deletions}`}
            expanded={open.has(file.path)}
            accessibilityRole="button"
            onPress={() => toggle(file.path)}
          />
          {open.has(file.path) ? <FilePatch patch={file.patch} /> : null}
        </View>
      ))}
    </>
  )
}

function TaskReview({
  enrollment,
  runId,
  task,
  approval,
  onDecided
}: {
  enrollment: CloudEnrollment | null | undefined
  runId: string
  task: Task
  approval: NeedsYouItem | null
  onDecided: () => void
}) {
  const t = useMobileTranslation()
  const request = useCloudBotsRequest()
  // Asked for on a tap, not on every run open: a diff can be large on a phone connection.
  const [open, setOpen] = useState(approval !== null)
  const diff = useQuery({
    queryKey: [
      ...cloudBotsKeys.run(enrollment?.deviceSessionId ?? null, runId),
      'diff',
      task.taskKey
    ],
    enabled: open && (enrollment?.deviceSessionId ?? null) !== null,
    queryFn: ({ signal }) =>
      request((call) => call('reviewDiff', { runId, taskKey: task.taskKey }, { signal })),
    retry: false
  })
  return (
    <SettingsSection
      title={
        approval
          ? t('cloudBots.review.approvalTitle', 'Approve “{{task}}”', { task: task.title })
          : t('cloudBots.review.changesTitle', 'Changes · {{task}}', { task: task.title })
      }
    >
      {!open ? (
        <ListRow
          title={t('cloudBots.review.show', 'Review changes')}
          accessibilityRole="button"
          navigates
          onPress={() => setOpen(true)}
        />
      ) : diff.isError ? (
        <SettingsEmptyRow>
          {failureMessage(failureState(cloudBotsFailureOf(diff.error)), t)}
        </SettingsEmptyRow>
      ) : !diff.data ? (
        <SettingsEmptyRow>{t('common.loading', 'Loading…')}</SettingsEmptyRow>
      ) : (
        <>
          <DiffFiles diff={diff.data} />
          {approval ? (
            <CloudBotReviewDecisions
              item={approval}
              diff={diff.data}
              // Re-reads every cloud-bots query: the diff (keyed under the run) and the approval.
              onReload={onDecided}
              onDecided={onDecided}
            />
          ) : null}
        </>
      )}
    </SettingsSection>
  )
}

export function CloudBotRunReview(props: {
  enrollment: CloudEnrollment | null | undefined
  runId: string
  tasks: readonly Task[]
  needsYou: readonly NeedsYouItem[] | undefined
  onDecided: () => void
}) {
  return (
    <>
      {props.tasks.map((task) => (
        <TaskReview
          key={task.taskKey}
          enrollment={props.enrollment}
          runId={props.runId}
          task={task}
          approval={pendingApprovalFor(props.needsYou, props.runId, task.taskKey)}
          onDecided={props.onDecided}
        />
      ))}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // The list row's own side padding (LIST_ROW_PADDING), so the patch lines up with the file rows.
  patch: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  line: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    lineHeight: 18,
    color: colors.textPrimary,
    paddingHorizontal: spacing.xs
  },
  add: { backgroundColor: colors.diffAddedBg },
  del: { backgroundColor: colors.diffDeletedBg },
  hunk: { color: colors.textMuted }
}))
