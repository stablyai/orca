import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { triggerError, triggerSelection } from '../../../../platform/haptics/haptics'
import {
  parseGitHubIssueOrPRLink,
  parseGitHubIssueOrPRNumber
} from '../../../../../../src/shared/github/repositories/links'
import { linkMobilePr } from '../../creation/mobile-pr-link'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { View } from '../../../../ui/primitives'
import { Button } from '../../../../ui/components/Button'
import { TextField } from '../../../../ui/components/TextField'
import { SheetHeader } from '../../../../ui/components/sheet-header'
import { SheetForm } from '../../../../ui/components/sheet-form'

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

  const label = parsed
    ? t('pullRequest.linkPrForm.linkNumber', 'Link #{{number}}', { number: parsed })
    : t('pullRequest.linkPrForm.linkButton', 'Link pull request')
  return (
    <View>
      <SheetHeader
        kind="form"
        title={t('pullRequest.linkPrForm.title', 'Link existing pull request')}
        cancel={{
          label: t('common.cancel', 'Cancel'),
          onPress: () => {
            if (!submittingRef.current) {
              onCancel()
            }
          },
          disabled: submitting
        }}
      />
      <SheetForm>
        <TextField
          label={t('pullRequest.linkPrForm.referenceLabel', 'PR number or GitHub URL')}
          value={input}
          onChangeText={setInput}
          placeholder={t(
            'pullRequest.linkPrForm.referencePlaceholder',
            '#123 or https://github.com/owner/repo/pull/123'
          )}
          error={error ?? undefined}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          disabled={submitting}
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
      </SheetForm>
      {/* The sheet's one verb, full width inside the 16 margin. */}
      <View className="px-4 pt-6 pb-4">
        <Button
          label={label}
          size="lg"
          onPress={() => void submit()}
          loading={submitting}
          disabled={!client || parsed === null}
        />
      </View>
    </View>
  )
}
