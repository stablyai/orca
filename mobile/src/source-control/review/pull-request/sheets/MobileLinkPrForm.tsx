import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { triggerError, triggerSelection } from '../../../../platform/haptics/haptics'
import {
  parseGitHubIssueOrPRLink,
  parseGitHubIssueOrPRNumber
} from '../../../../../../src/shared/github/repositories/links'
import { linkMobilePr } from '../../creation/mobile-pr-link'
import { TextField } from '../../../../components/composer-input/TextField'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { prSheetStylesSheet } from '../pr-tab-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

type Props = {
  client: RpcClient | null
  worktreeId: string
  onCancel: () => void
  onLinked: () => void
  onSubmittingChange?: (submitting: boolean) => void
}

// Desktop's parser accepts any GitHub host (GHES included); an issue URL is not a PR link.
function parsePrReference(input: string): number | null {
  const link = parseGitHubIssueOrPRLink(input)
  if (link) {
    return link.type === 'pr' ? link.number : null
  }
  return parseGitHubIssueOrPRNumber(input)
}

// The PR tab's Link sheet: one field and its commit, as every sheet's.
export function MobileLinkPrForm({
  client,
  worktreeId,
  onCancel,
  onLinked,
  onSubmittingChange
}: Props) {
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

  const parsed = parsePrReference(input)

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
      const outcome = await linkMobilePr(client, worktreeId, parsed)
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
  }, [client, onLinked, parsed, worktreeId])

  return (
    <View>
      <SheetHeader
        title={t('pullRequest.linkPrForm.title', 'Link existing pull request')}
        leading={{
          label: t('common.cancel', 'Cancel'),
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
          placeholder={t(
            'pullRequest.linkPrForm.referencePlaceholder',
            '#123 or https://github.com/owner/repo/pull/123'
          )}
          accessibilityLabel={t('pullRequest.linkPrForm.referenceLabel', 'PR number or GitHub URL')}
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
              ? t('pullRequest.linkPrForm.linkNumber', 'Link #{{number}}', { number: parsed })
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
