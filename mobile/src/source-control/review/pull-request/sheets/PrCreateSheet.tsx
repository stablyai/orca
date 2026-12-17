import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  triggerError,
  triggerSelection,
  triggerSuccess
} from '../../../../platform/haptics/haptics'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import {
  hostedReviewBaseLabel,
  normalizeHostedReviewHeadRef
} from '../../../../../../src/shared/source-control/hosted-review/hosted-review-refs'
import { hostedReviewProviderSupportsDraft } from '../../../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import {
  hostedReviewCopy,
  mobileHostedReviewCreateIntentProgressMessage
} from '../../creation/hosted-review-copy'
import type { MobileHostedReviewCreateIntentProgress } from '../../creation/mobile-hosted-review-create-intent'

import {
  isMobileHostedReviewCommitFailure,
  runMobileHostedReviewCreateIntent
} from '../../creation/mobile-hosted-review-create-intent-runner'
import {
  cancelMobilePrFields,
  generateMobilePrFields,
  loadMobilePrCreateDraft
} from '../../creation/mobile-pr-create-draft'
import {
  getMobileCommitFailureStagedEntries,
  type MobileCommitFailureRecovery
} from '../../../commits/mobile-commit-failure-recovery'
import { useMobileCommitFailureRecovery } from '../../../commits/use-mobile-commit-failure-recovery'
import { MobileCommitFailurePanel } from '../../../commits/MobileCommitFailurePanel'
import { textGenerationErrorText } from '../../../commits/text-generation-failure-copy'
import type { MobilePrTab } from '../use-mobile-pr-tab'
import { prSheetStylesSheet as sheetStylesSheet } from '../pr-tab-styles'
import { PrBasePicker } from './PrBasePicker'
import { PrCreateDraftRow, PrCreateDraftWarning } from './PrCreateDraftField'
import { PrCreateReviewMessage, type PrCreateReviewMessageState } from './PrCreateReviewMessage'
import { MessageBox } from '../../../../components/composer-input/MessageBox'
import { groupFieldStylesSheet } from '../../../../components/composer-input/composer-input-styles'
import { workspaceDraftRowKey } from '../../../../drafts/durable-draft-rows'
import {
  updateDurableDraftField,
  useDurableDraftField
} from '../../../../drafts/durable-draft-fields'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-workspace-client'
import { BITBUCKET_DRAFT_CREATION_RUNTIME_CAPABILITY } from '../../../../../../src/shared/source-control/runtime/source-control-runtime-capabilities'

// The provider rides along so a kept draft reopens without asking the host again.
type Fields = { title: string; body: string; base: string; draft: boolean; provider: string }

function keepCreateField(key: string, patch: Partial<Fields>): void {
  for (const [name, value] of Object.entries(patch)) {
    updateDurableDraftField(key, name, value === true ? 'yes' : value === false ? '' : value)
  }
}

// The first edit keeps the whole form. The provider is never empty, so it is what marks a kept draft.
function keepCreateFields(key: string, fields: Fields | null): void {
  keepCreateField(key, fields ?? { provider: '', title: '', body: '', base: '', draft: false })
}

function useKeptCreateFields(key: string | null): Fields | null {
  const [provider] = useDurableDraftField(key, 'provider')
  const [title] = useDurableDraftField(key, 'title')
  const [body] = useDurableDraftField(key, 'body')
  const [base] = useDurableDraftField(key, 'base')
  const [draft] = useDurableDraftField(key, 'draft')
  return useMemo(
    () => (provider ? { title, body, base, draft: draft === 'yes', provider } : null),
    [base, body, draft, provider, title]
  )
}

// One Create flow for every entry point and all five providers: seed from commits, push if needed, land on the PR tab.
export function PrCreateSheet({ tab }: { tab: MobilePrTab }) {
  const styles = useThemedStyles(stylesSheet)
  const sheetStyles = useThemedStyles(sheetStylesSheet)
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { client, hostId, worktreeId, gitBranch } = tab
  const executionHost = useWorkspaceExecutionHost()
  const bitbucketDraftCreationSupported = useRouteCapability(
    BITBUCKET_DRAFT_CREATION_RUNTIME_CAPABILITY
  )
  const creating = tab.creatingPr
  const setCreating = tab.setCreatingPr
  // What was typed waits, per workspace branch, through Cancel and the app being killed.
  const keptKey = gitBranch
    ? workspaceDraftRowKey('prCreate', { hostId, executionHost, worktreeId }, gitBranch)
    : null
  const kept = useKeptCreateFields(keptKey)
  const [seeded, setSeeded] = useState<Fields | null>(null)
  const [seedError, setSeedError] = useState<string | null>(null)
  const fields = kept ?? seeded
  const supportsDraft = hostedReviewProviderSupportsDraft(
    fields?.provider ?? '',
    bitbucketDraftCreationSupported
  )
  const draftUnavailable = fields?.draft === true && !supportsDraft
  const [pickingBase, setPickingBase] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [message, setMessage] = useState<PrCreateReviewMessageState | null>(null)
  const [commitFailure, setCommitFailure] = useState<MobileCommitFailureRecovery | null>(null)
  const commitFailureAction = useMobileCommitFailureRecovery({
    client,
    connState: tab.connState,
    worktreeId,
    workspaceLabel: tab.workspaceLabel,
    failure: commitFailure
  })
  const statusRef = useRef(tab.gitStatus)
  useLayoutEffect(() => {
    statusRef.current = tab.gitStatus
  })
  const commitsAheadRef = useRef(tab.commitsAhead)
  useLayoutEffect(() => {
    commitsAheadRef.current = tab.commitsAhead
  })
  // Seed once per open, and not over a kept draft: a reconnect or a status reload must not overwrite what was typed.
  const seedRef = useRef(kept !== null)

  useEffect(() => {
    if (!client || !gitBranch || seedRef.current) {
      return
    }
    let cancelled = false
    void loadMobilePrCreateDraft(client, worktreeId, {
      branch: gitBranch,
      status: statusRef.current,
      commitsAhead: commitsAheadRef.current
    })
      .then((loaded) => {
        if (!cancelled) {
          seedRef.current = true
          setSeeded({
            title: loaded.title,
            body: loaded.body,
            base: loaded.base,
            draft: false,
            provider: loaded.prefill.provider
          })
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSeedError(err instanceof Error ? err.message : String(err))
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, gitBranch, worktreeId])

  const copy = hostedReviewCopy(fields?.provider, t)
  const title = t('pullRequest.createSheet.title', 'Create {{reviewLabel}}', {
    reviewLabel: copy.reviewLabel
  })
  // The first edit turns the seeded fields into a kept draft. Later ones write only what they change, so a
  // late Write with AI answer can't undo a toggle made meanwhile.
  const keptRef = useRef(kept)
  useLayoutEffect(() => {
    keptRef.current = kept
  })
  const update = (patch: Partial<Fields>) => {
    if (!keptKey || !fields) {
      return
    }
    if (keptRef.current) {
      keepCreateField(keptKey, patch)
    } else {
      keepCreateFields(keptKey, { ...fields, ...patch })
    }
  }

  // Closing the sheet cancels a running generation, drops its late answer and keeps typed fields; a reconnect does none.
  const generationRef = useRef(0)
  const generatingRef = useRef(false)
  useLayoutEffect(() => {
    generatingRef.current = generating
  })
  const closeTargetRef = useRef({ client, worktreeId })
  useLayoutEffect(() => {
    closeTargetRef.current = { client, worktreeId }
  })
  useEffect(
    () => () => {
      generationRef.current += 1
      const target = closeTargetRef.current
      if (generatingRef.current && target.client) {
        void cancelMobilePrFields(target.client, target.worktreeId).catch(() => {})
      }
    },
    []
  )

  const writeWithAi = async () => {
    if (!client || !fields || generating) {
      return
    }
    const generation = ++generationRef.current
    setGenerating(true)
    setMessage(null)
    try {
      const result = await generateMobilePrFields(client, worktreeId, fields)
      if (generation !== generationRef.current) {
        return
      }
      if (result.success) {
        update({ title: result.fields.title || fields.title, body: result.fields.body })
      } else if (!result.canceled) {
        setMessage({ text: textGenerationErrorText(result), error: true })
      }
    } catch (err) {
      if (generation === generationRef.current) {
        setMessage({ text: err instanceof Error ? err.message : String(err), error: true })
      }
    } finally {
      if (generation === generationRef.current) {
        setGenerating(false)
      }
    }
  }

  // A second tap can land before `creating` re-renders, so a ref guards the push-and-create.
  const createInFlightRef = useRef(false)
  const create = async () => {
    const blocked = creating || createInFlightRef.current || draftUnavailable
    if (!client || !gitBranch || !fields || blocked) {
      return
    }
    createInFlightRef.current = true
    triggerSelection()
    const createdKey = keptKey
    setCreating(true)
    setMessage(null)
    setCommitFailure(null)
    tab.beforeCreate?.()
    let progress: MobileHostedReviewCreateIntentProgress | null = null
    try {
      const outcome = await runMobileHostedReviewCreateIntent(client, worktreeId, {
        branch: gitBranch,
        title: fields.title,
        fields,
        status: statusRef.current,
        commitMessage: tab.readCommitMessage?.(),
        readCommitMessage: tab.readCommitMessage,
        onProgress: (next) => {
          progress = next
          setMessage({ text: mobileHostedReviewCreateIntentProgressMessage(next), error: false })
        }
      })
      if (!outcome.ok) {
        tab.onCreateSettled?.({ created: null, committed: outcome.committed === true })
        triggerError()
        if (isMobileHostedReviewCommitFailure(outcome, progress)) {
          setCommitFailure({
            error: outcome.error,
            commitMessage: outcome.commitMessage ?? fields.title,
            stagedEntries: getMobileCommitFailureStagedEntries(
              outcome.status?.entries ?? statusRef.current?.entries
            )
          })
        }
        setMessage({ text: outcome.error, error: true, inspectUrl: outcome.inspectUrl })
        return
      }
      triggerSuccess()
      setCreating(false)
      // The PR exists now, so nothing carries over to the next Create on this branch, even when a branch or
      // client change closed this sheet mid-run.
      setSeeded(fields)
      if (createdKey) {
        keepCreateFields(createdKey, null)
      }
      const created = {
        url: outcome.url,
        warning: outcome.warning ?? null,
        provider: outcome.prefill.provider,
        committed: outcome.committed
      }
      // A Created notice is another modal, so it waits for this sheet to finish closing.
      tab.closeSheetThen(() => tab.onCreateSettled?.({ created, committed: outcome.committed }))
    } catch (err) {
      triggerError()
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      createInFlightRef.current = false
      setCreating(false)
    }
  }

  if (pickingBase && fields) {
    return (
      <PrBasePicker
        tab={tab}
        current={fields.base}
        onPick={(base) => {
          update({ base })
          setPickingBase(false)
        }}
        onBack={() => setPickingBase(false)}
      />
    )
  }

  return (
    <View>
      <SheetHeader
        title={title}
        subtitle={gitBranch ? normalizeHostedReviewHeadRef(gitBranch) : undefined}
        leading={{
          label: t('common.cancel', 'Cancel'),
          onPress: tab.closeSheet,
          disabled: creating
        }}
        {...(fields
          ? {
              trailing: {
                label: t('pullRequest.createSheet.create', 'Create'),
                onPress: () => void create(),
                busy: creating,
                disabled:
                  fields.title.trim().length === 0 ||
                  !fields.base.trim() ||
                  generating ||
                  draftUnavailable
              }
            }
          : {})}
      />
      {!fields ? (
        <View style={styles.loading}>
          {!gitBranch ? (
            <Text style={sheetStyles.note}>
              {t(
                'pullRequest.prSidebarCreateEmptyState.branchRequired',
                'Check out a branch before creating a pull request.'
              )}
            </Text>
          ) : seedError ? (
            <Text style={sheetStyles.error}>{seedError}</Text>
          ) : (
            <ActivityIndicator color={colors.textSecondary} />
          )}
        </View>
      ) : (
        <View style={sheetStyles.body}>
          <ListGroup>
            <MessageBox
              key="title"
              value={fields.title}
              // A title is one line that wraps, as on GitHub.
              onChangeText={(value) => update({ title: value.replace(/\n/g, ' ') })}
              // Write with AI rewrites the title too, so it is locked until the answer lands.
              editable={!creating && !generating}
              lines={TITLE_LINES}
              placeholder={t('pullRequest.createSheet.titleLabel', 'Title')}
              accessibilityLabel={t('pullRequest.createSheet.titleLabel', 'Title')}
              style={groupFieldStyles.lines}
            />
            <MessageBox
              key="body"
              value={fields.body}
              onChangeText={(value) => update({ body: value })}
              editable={!creating && !generating}
              placeholder={t('pullRequest.createSheet.descriptionLabel', 'Description')}
              accessibilityLabel={t('pullRequest.createSheet.descriptionLabel', 'Description')}
              style={groupFieldStyles.lines}
            />
            <ListRow
              key="ai"
              title={t('pullRequest.createSheet.writeWithAi', 'Write with AI')}
              accent
              accessory={
                generating ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null
              }
              onPress={() => void writeWithAi()}
              busy={generating}
              disabled={creating}
            />
          </ListGroup>
          <ListGroup>
            <ListRow
              key="base"
              title={t('pullRequest.createSheet.base', 'Base')}
              value={hostedReviewBaseLabel(fields.base)}
              picker
              onPress={() => setPickingBase(true)}
              // Generated text describes the base it was asked about, so the base waits for it.
              disabled={creating || generating}
            />
            {supportsDraft || fields.draft ? (
              <PrCreateDraftRow
                draft={fields.draft}
                disabled={creating}
                onChange={(draft) => update({ draft })}
              />
            ) : null}
          </ListGroup>
          <PrCreateDraftWarning visible={draftUnavailable} />
          {commitFailure ? (
            <MobileCommitFailurePanel failure={commitFailure} action={commitFailureAction} />
          ) : message ? (
            <PrCreateReviewMessage message={message} />
          ) : null}
        </View>
      )}
    </View>
  )
}

const TITLE_LINES = { min: 1, max: 3 }

const stylesSheet = themedStyleSheet(() => ({
  loading: { padding: spacing.xl, alignItems: 'center' }
}))
