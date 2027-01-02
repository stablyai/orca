import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { KeyboardAvoidingView, Text, View } from 'react-native'
import { GitPullRequest, Sparkles } from 'lucide-react-native'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { useMobileAgentHostScope } from '../../../agents/mobile-agent-host-context'
import { useRegisteredAgentMark } from '../../../agents/registered-agent-marks'
import { useMobileRegisteredAgent } from '../../../session/native-chat/agent-session/use-mobile-registered-agent'
import { commentBodyKeepingBlockIndent } from '#shared/github/comments/comment-body-indent'
import type { DiffHunkLine } from '#shared/github/comments/pr-comment-diff-hunk'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { hostOs } from '../../../platform/host-os'
import { gitHubCommentRange } from '../diff-actions/mobile-diff-review-github'
import type { useMobileDiffReviewController } from '../use-mobile-diff-review-controller'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { TextField } from '../../../components/composer-input/TextField'
import { ListGroup, ListRow, SectionHeader } from '../../../components/list/ListGroup'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { mobileDiffReviewStylesSheet } from './mobile-diff-review-screen-styles'
import { prSheetStylesSheet } from '../pull-request/pr-tab-styles'
import { PrThreadCode } from '../pull-request/comments/PrThreadCode'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import type { ReviewSheet } from '../diff-actions/mobile-diff-review-sheets'
import { placePickedLines, type PickedLines } from '../diff-state/mobile-diff-line-changes'
import type { MobileReviewNotesTarget } from '../terminal-delivery/review-terminal-reply-schema'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useActionError } from '../../../query/offline-refusal'

type Props = {
  controller: ReturnType<typeof useMobileDiffReviewController>
}

// Enough of the picked lines to recognise them; the diff under the sheet shows the rest.
const MAX_QUOTED_LINES = 6

// The picked lines' one comment sheet: a note for the workspace's agent, or a comment on the pull request.
export function MobileDiffReviewRangeSheet({
  controller,
  range
}: Props & { range: Extract<ReviewSheet, { kind: 'range' }> }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileDiffReviewStylesSheet)
  const prSheetStyles = useThemedStyles(prSheetStylesSheet)
  const t = useMobileTranslation()
  const { picked } = range
  const [openedOn] = useState(controller.currentItem)
  // Only the file the lines were picked in; another file's lines never take this note.
  const item = controller.currentItem?.key === picked.itemKey ? controller.currentItem : null
  const { agent, agentName, hostScope, targets } = useNotesTargets(controller)
  const [destination, setDestination] = useState<'agent' | 'github'>('agent')
  const [busy, setBusy] = useState(false)
  const [postError, setPostError] = useActionError(controller.connState === 'connected')
  const body = controller.composerBody
  const gitHubBody = commentBodyKeepingBlockIndent(controller.composerBody)
  // An agent moves the lines while the note is written, or takes them or their file away: then it has nowhere to go.
  const { diffState } = controller
  const placed = useMemo(
    () => (item && diffState.kind === 'ready' ? placePickedLines(picked, diffState.lines) : null),
    [diffState, item, picked]
  )
  const lines = placed ?? picked
  const linesGone = placed === null
  const onGitHub = gitHubCommentRange(controller.github, item, lines) !== null
  const toGitHub = onGitHub && destination === 'github'
  // GitHub stopped taking these lines (the branch moved, say): Send waits for the agent row, never posts elsewhere.
  const gitHubGone = destination === 'github' && !onGitHub
  const title =
    lines.startLine === lines.line
      ? t('components.diffReviewDrawers.rangeLine', 'Line {{line}}', { line: lines.line })
      : t('components.diffReviewDrawers.rangeLines', 'Lines {{startLine}}–{{line}}', {
          startLine: lines.startLine,
          line: lines.line
        })
  // The note whose save just lost its answer, so the computer may hold it.
  const [unanswered, setUnanswered] = useState<{ id: string; body: string } | null>(null)
  const send = (byItself = false) => {
    if (!item || !placed) {
      return
    }
    setBusy(true)
    setPostError(null)
    setUnanswered(null)
    const sent: Promise<{ ok: true } | { ok: false; error: string | null; unansweredId?: string }> =
      toGitHub
        ? controller
            .commentOnGitHub({
              item,
              startLine: placed.startLine,
              line: placed.line,
              body: gitHubBody
            })
            .then((posted) => {
              if (posted.ok) {
                controller.clearSavedNote(body)
                // Only this sheet; text typed since stays.
                controller.closeSheet('range', range)
              }
              return posted
            })
        : controller.sendRange(range, targets ?? undefined)
    void sent
      .then((result) => {
        if (result.ok) {
          controller.clearLines(picked)
        } else {
          setPostError(result.error)
          // Send goes on by itself once per tap, so nothing can keep it going.
          if (result.unansweredId && !byItself) {
            setUnanswered({ id: result.unansweredId, body })
          }
        }
      })
      .finally(() => setBusy(false))
  }
  const canSend = body.trim() !== '' && !gitHubGone && item !== null && !linesGone
  // The notes read since the connection came back hold it, so Send goes on from there.
  const landed =
    canSend &&
    !toGitHub &&
    controller.connState === 'connected' &&
    unanswered?.body === body &&
    controller.screenState.kind === 'ready' &&
    controller.screenState.comments.some(({ id }) => id === unanswered.id)
  const goOn = useEffectEvent(() => send(true))
  useEffect(() => {
    if (landed) {
      goOn()
    }
  }, [landed])
  return (
    <KeyboardAvoidingView behavior={hostOs() === 'ios' ? 'padding' : undefined}>
      <SheetHeader
        title={title}
        {...(openedOn ? { subtitle: getRuntimePathBasename(openedOn.filePath) } : {})}
        leading={{
          label: t('common.cancel', 'Cancel'),
          onPress: () => controller.closeSheet('range', range)
        }}
        trailing={{
          label: t('components.diffReviewDrawers.send', 'Send'),
          onPress: () => send(),
          busy,
          disabled: !canSend
        }}
      />
      <View style={prSheetStyles.body}>
        <PrThreadCode lines={quotedLines(picked, lines.line - picked.line)} />
        <TextField
          value={controller.composerBody}
          onChangeText={controller.setComposerBody}
          autoFocus
          multiline
          placeholder={t(
            'components.diffReviewDrawers.rangePlaceholder',
            'What should change here?'
          )}
          accessibilityLabel={title}
          style={styles.rangeField}
        />
        {linesGone ? (
          <Text style={prSheetStyles.error}>
            {t(
              'components.diffReviewDrawers.rangeGone',
              'These lines have changed. Close this and pick them again. Your note is kept.'
            )}
          </Text>
        ) : postError ? (
          <Text style={prSheetStyles.error}>{postError}</Text>
        ) : null}
        {onGitHub || gitHubGone ? (
          <View>
            <SectionHeader title={t('components.diffReviewDrawers.sendTo', 'Send to')} first />
            <ListGroup>
              <ListRow
                leading={
                  agent ? (
                    <MobileAgentIcon agentId={agent} hostId={hostScope} size={18} />
                  ) : (
                    <Sparkles size={18} color={colors.textSecondary} strokeWidth={2} />
                  )
                }
                title={
                  agentName
                    ? t(
                        'components.diffReviewDrawers.agentInWorkspace',
                        '{{agent}} in this workspace',
                        {
                          agent: agentName
                        }
                      )
                    : t(
                        'components.diffReviewDrawers.anAgentInWorkspace',
                        'Agent in this workspace'
                      )
                }
                selected={destination === 'agent'}
                accessibilityRole="radio"
                onPress={() => setDestination('agent')}
                disabled={busy}
              />
              <ListRow
                leading={<GitPullRequest size={18} color={colors.textSecondary} strokeWidth={2} />}
                title={t('components.diffReviewDrawers.gitHubOnPr', 'GitHub, on PR #{{number}}', {
                  number: controller.github?.prNumber ?? 0
                })}
                selected={destination === 'github'}
                accessibilityRole="radio"
                onPress={() => setDestination('github')}
                disabled={busy || gitHubGone}
              />
            </ListGroup>
          </View>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  )
}

/** The code as it was picked, `shift` lines further down now. */
function quotedLines(
  { lines, startLine, line: endLine }: PickedLines,
  shift: number
): DiffHunkLine[] {
  return lines
    .filter(
      (line) =>
        line.kind !== 'delete' &&
        line.newLineNumber !== undefined &&
        line.newLineNumber >= startLine &&
        line.newLineNumber <= endLine
    )
    .slice(0, MAX_QUOTED_LINES)
    .map((line, index) => ({
      index,
      number: line.newLineNumber === undefined ? null : line.newLineNumber + shift,
      sign: line.kind === 'add' ? '+' : ' ',
      text: line.text
    }))
}

// The workspace's chats and terminals, listed once per sheet: Send reuses them, and the agent row names the one agent.
function useNotesTargets(controller: Props['controller']) {
  const [targets, setTargets] = useState<readonly MobileReviewNotesTarget[] | null>(null)
  const loadTargets = controller.loadTargets
  useEffect(() => {
    let active = true
    void loadTargets()
      .then((listed) => {
        if (active) {
          setTargets(listed)
        }
      })
      // The row still works without a name; sending lists them again and reports its own failure.
      .catch(() => {})
    return () => {
      active = false
    }
  }, [loadTargets])
  const agents = targets?.filter((target) => target.agent !== undefined) ?? []
  const [only] = agents
  const agent = agents.length === 1 && only?.agent ? only.agent : null
  const builtInName = agent ? tuiAgentDisplayName(agent) : null
  const contextHost = useMobileAgentHostScope()
  const hostScope =
    controller.client?.getHostScope?.() ?? contextHost ?? (controller.hostId || undefined)
  const registeredAgent = useMobileRegisteredAgent(
    controller.client,
    controller.connState === 'connected' && agent !== null && builtInName === null,
    agent
  )
  const registeredMark = useRegisteredAgentMark(agent ?? '', hostScope)
  const registeredName =
    registeredAgent?.displayName?.trim() || registeredMark?.displayName?.trim() || null
  const agentName = agent ? (builtInName ?? registeredName ?? (only?.title || null)) : null
  return { agent, agentName, hostScope, targets }
}
