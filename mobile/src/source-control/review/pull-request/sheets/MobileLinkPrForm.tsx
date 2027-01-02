import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { triggerError, triggerSelection } from '../../../../platform/haptics/haptics'
import {
  parseGitHubIssueOrPRLink,
  parseGitHubIssueOrPRNumber
} from '#shared/github/repositories/links'
import {
  parseGitLabIssueOrMRLink,
  parseGitLabIssueOrMRNumber
} from '#shared/new-workspace/gitlab-links'
import { linkMobileHostedReview, linkMobilePr } from '../../creation/mobile-pr-link'
import type { PrSidebarProvider } from '../mobile-pr-sidebar-state'
import { TextField } from '../../../../components/composer-input/TextField'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { prSheetStylesSheet } from '../pr-tab-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { isPositiveSafeInteger } from '#shared/validation/positive-safe-integer'

type Props = {
  client: RpcClient | null
  worktreeId: string
  provider?: PrSidebarProvider
  onCancel: () => void
  onLinked: () => void
  onSubmittingChange?: (submitting: boolean) => void
  onDirtyChange?: (dirty: boolean) => void
}

// Desktop's parser accepts any GitHub/GitLab host (GHES and self-managed included).
function parseReviewReference(input: string, provider: PrSidebarProvider): number | null {
  if (provider === 'gitlab') {
    const link = parseGitLabIssueOrMRLink(input)
    if (link) {
      return link.type === 'mr' && isPositiveSafeInteger(link.number) ? link.number : null
    }
    if (!/^!?\d+$/.test(input.trim())) {
      return null
    }
    const number = parseGitLabIssueOrMRNumber(input)
    return isPositiveSafeInteger(number) ? number : null
  }
  const link = parseGitHubIssueOrPRLink(input)
  if (link) {
    return link.type === 'pr' && isPositiveSafeInteger(link.number) ? link.number : null
  }
  const number = parseGitHubIssueOrPRNumber(input)
  return isPositiveSafeInteger(number) ? number : null
}

// The PR tab's Link sheet: one field and its commit, as every sheet's.
export function MobileLinkPrForm({
  client,
  worktreeId,
  provider = 'github',
  onCancel,
  onLinked,
  onSubmittingChange,
  onDirtyChange
}: Props) {
  const isGitLab = provider === 'gitlab'
  const sheetStyles = useThemedStyles(prSheetStylesSheet)
  const t = useMobileTranslation()
  const [input, setInput] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submittingRef = useRef(false)
  const onSubmittingChangeRef = useRef(onSubmittingChange)
  useLayoutEffect(() => {
    onSubmittingChangeRef.current = onSubmittingChange
  })
  const dirty = input.trim() !== ''
  useLayoutEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])

  const parsed = parseReviewReference(input, provider)

  const submit = useCallback(async () => {
    if (!client || submittingRef.current || parsed === null) {
      return
    }
    submittingRef.current = true
    triggerSelection()
    setSubmitting(true)
    onSubmittingChangeRef.current?.(true)
    setError(null)
    try {
      const outcome = isGitLab
        ? await linkMobileHostedReview(client, worktreeId, 'gitlab', parsed)
        : await linkMobilePr(client, worktreeId, parsed)
      if (outcome.ok) {
        onLinked()
      } else {
        triggerError()
        setError(outcome.error)
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
      onSubmittingChangeRef.current?.(false)
    }
  }, [client, isGitLab, onLinked, parsed, worktreeId])

  return (
    <View>
      <SheetHeader
        title={
          isGitLab
            ? t('pullRequest.linkMrForm.title', 'Link existing merge request')
            : t('pullRequest.linkPrForm.title', 'Link existing pull request')
        }
        leading={{
          label: t('common.cancel', 'Cancel'),
          symbol: 'close',
          onPress: () => {
            if (!submittingRef.current) {
              onCancel()
            }
          },
          disabled: submitting
        }}
      />
      <View style={sheetStyles.body}>
        <TextField
          value={input}
          onChangeText={setInput}
          placeholder={
            isGitLab
              ? t(
                  'pullRequest.linkMrForm.referencePlaceholder',
                  '!123 or https://gitlab.com/group/project/-/merge_requests/123'
                )
              : t(
                  'pullRequest.linkPrForm.referencePlaceholder',
                  '#123 or https://github.com/owner/repo/pull/123'
                )
          }
          accessibilityLabel={
            isGitLab
              ? t('pullRequest.linkMrForm.referenceLabel', 'MR number or GitLab URL')
              : t('pullRequest.linkPrForm.referenceLabel', 'PR number or GitHub URL')
          }
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          editable={!submitting}
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
        {error ? <Text style={sheetStyles.error}>{error}</Text> : null}
        <SheetPrimaryButton
          label={
            parsed
              ? isGitLab
                ? t('pullRequest.linkMrForm.linkNumber', 'Link !{{number}}', { number: parsed })
                : t('pullRequest.linkPrForm.linkNumber', 'Link #{{number}}', { number: parsed })
              : isGitLab
                ? t('pullRequest.linkMrForm.linkButton', 'Link merge request')
                : t('pullRequest.linkPrForm.linkButton', 'Link pull request')
          }
          onPress={() => void submit()}
          busy={submitting}
          disabled={!client || parsed === null}
        />
      </View>
    </View>
  )
}
