import { useEffect, useState } from 'react'
import { KeyboardAvoidingView } from 'react-native'
import { GitPullRequest, Sparkles } from 'lucide-react-native'
import { getRuntimePathBasename } from '../../../../../src/shared/file-access/cross-platform-path'
import { tuiAgentDisplayName } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { DiffHunkLine } from '../../../../../src/shared/github/comments/pr-comment-diff-hunk'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { hostOs } from '../../../platform/host-os'
import { canCommentOnGitHub } from '../diff-actions/mobile-diff-review-github'
import type { useMobileDiffReviewController } from '../use-mobile-diff-review-controller'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { PrThreadCode } from '../pull-request/comments/PrThreadCode'
import { View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { ReviewNoteField } from './ReviewNoteField'
import type { ReviewSheet } from '../diff-actions/mobile-diff-review-sheets'
import type { MobileReviewTerminalTab } from '../terminal-delivery/review-terminal-reply-schema'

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
  const t = useMobileTranslation()
  // Only the file the lines were picked in; another file's lines never take this note.
  const item = controller.currentItem?.key === range.itemKey ? controller.currentItem : null
  const closeSheet = controller.closeSheet
  useEffect(() => {
    if (!item) {
      closeSheet('range', range)
    }
  }, [closeSheet, item, range])
  const { agent, agentName, terminals } = useAgentTerminals(controller)
  const [destination, setDestination] = useState<'agent' | 'github'>('agent')
  const [busy, setBusy] = useState(false)
  const [postError, setPostError] = useState<string | null>(null)
  const body = controller.composerBody.trim()
  const onGitHub = canCommentOnGitHub(controller.github, item, range) && item !== null
  const toGitHub = onGitHub && destination === 'github'
  // GitHub stopped taking these lines (the branch moved, say): Send waits for the agent row, never posts elsewhere.
  const gitHubGone = destination === 'github' && !onGitHub
  const title =
    range.startLine === range.line
      ? t('components.diffReviewDrawers.rangeLine', 'Line {{line}}', { line: range.line })
      : t('components.diffReviewDrawers.rangeLines', 'Lines {{startLine}}–{{line}}', {
          startLine: range.startLine,
          line: range.line
        })
  const send = () => {
    setBusy(true)
    setPostError(null)
    const sent =
      toGitHub && item
        ? controller
            .commentOnGitHub({ item, startLine: range.startLine, line: range.line, body })
            .then((posted) => {
              if (posted.ok) {
                controller.clearSavedNote(body)
                // Only this sheet; text typed since stays.
                controller.closeSheet('range', range)
              }
              return posted
            })
        : controller.sendRange(range, terminals ?? undefined)
    void sent
      .then((result) => {
        if (result.ok) {
          controller.clearLines(range)
        } else {
          setPostError(result.error)
        }
      })
      .finally(() => setBusy(false))
  }
  return (
    <KeyboardAvoidingView behavior={hostOs() === 'ios' ? 'padding' : undefined}>
      <SheetHeader
        kind="form"
        title={title}
        cancel={{
          label: t('common.cancel', 'Cancel'),
          onPress: () => controller.closeSheet('range', range)
        }}
        confirm={{
          label: t('components.diffReviewDrawers.send', 'Send'),
          onPress: send,
          // Dimmed while it sends.
          disabled: busy || !body || gitHubGone || !item
        }}
      />
      {item ? (
        <Text variant="mono" tone="muted" numberOfLines={1} className="px-4 text-center">
          {getRuntimePathBasename(item.filePath)}
        </Text>
      ) : null}
      <View className="gap-4 px-4 pt-4">
        <PrThreadCode lines={quotedLines(controller, range)} />
        <ReviewNoteField
          value={controller.composerBody}
          onChangeText={controller.setComposerBody}
          placeholder={t(
            'components.diffReviewDrawers.rangePlaceholder',
            'What should change here?'
          )}
          accessibilityLabel={title}
        />
        {postError ? (
          <Text variant="footnote" tone="danger">
            {postError}
          </Text>
        ) : null}
      </View>
      {onGitHub || gitHubGone ? (
        <ListSection
          variant="plain"
          header={t('components.diffReviewDrawers.sendTo', 'Send to')}
          className="pb-4"
        >
          <ListRow
            leading={
              agent
                ? { kind: 'custom', node: <MobileAgentIcon agentId={agent} size={20} />, width: 24 }
                : { kind: 'icon', icon: Sparkles }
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
                : t('components.diffReviewDrawers.anAgentInWorkspace', 'Agent in this workspace')
            }
            selected={destination === 'agent'}
            role="radio"
            onPress={() => setDestination('agent')}
            disabled={busy}
          />
          <ListRow
            leading={{ kind: 'icon', icon: GitPullRequest }}
            title={t('components.diffReviewDrawers.gitHubOnPr', 'GitHub, on PR #{{number}}', {
              number: controller.github?.prNumber ?? 0
            })}
            selected={destination === 'github'}
            role="radio"
            onPress={() => setDestination('github')}
            disabled={busy || gitHubGone}
          />
        </ListSection>
      ) : (
        <View className="h-4" />
      )}
    </KeyboardAvoidingView>
  )
}

function quotedLines(
  controller: Props['controller'],
  range: { startLine: number; line: number }
): DiffHunkLine[] {
  const { diffState } = controller
  if (diffState.kind !== 'ready') {
    return []
  }
  return diffState.lines
    .filter(
      (line) =>
        line.kind !== 'delete' &&
        line.newLineNumber !== undefined &&
        line.newLineNumber >= range.startLine &&
        line.newLineNumber <= range.line
    )
    .slice(0, MAX_QUOTED_LINES)
    .map((line, index) => ({
      index,
      number: line.newLineNumber ?? null,
      sign: line.kind === 'add' ? '+' : ' ',
      text: line.text
    }))
}

// The workspace's terminals, listed once per sheet: Send reuses them, and the agent row names the one agent.
function useAgentTerminals(controller: Props['controller']) {
  const [terminals, setTerminals] = useState<readonly MobileReviewTerminalTab[] | null>(null)
  const loadTerminals = controller.loadTerminals
  useEffect(() => {
    let active = true
    void loadTerminals()
      .then((listed) => {
        if (active) {
          setTerminals(listed)
        }
      })
      // The row still works without a name; sending lists terminals again and reports its own failure.
      .catch(() => {})
    return () => {
      active = false
    }
  }, [loadTerminals])
  const agents = terminals?.filter((terminal) => terminal.agent !== undefined) ?? []
  const [only] = agents
  const agent = agents.length === 1 && only?.agent ? only.agent : null
  const agentName = agent ? (tuiAgentDisplayName(agent) ?? only?.title ?? null) : null
  return { agent, agentName, terminals }
}
