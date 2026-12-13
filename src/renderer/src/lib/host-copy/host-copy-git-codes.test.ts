import { afterEach, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { HOST_COPY, type GitHostCopyCode } from '../../../../shared/host-copy/host-copy'
import { hostedReviewCreateFailureMessage } from '../../components/right-sidebar/hosted-review/provider-actions/hosted-review-create-failure-copy'
import { hostCopyCodedText } from './host-copy-text'

const ZH_HANT: [GitHostCopyCode, string][] = [
  ['gitAmInProgress', '請先完成或中止進行中的 git am，再提交。'],
  ['noMergeInProgress', '沒有進行中的合併。'],
  ['rebaseStateChanged', '檢查期間重定基底狀態已變更。']
]

describe('git and hosted-review failure codes', () => {
  afterEach(async () => {
    await setRendererUiLanguage('en')
  })

  it('keeps the English hosts sent before the codes', () => {
    expect(HOST_COPY.gitAmInProgress).toBe(
      'Finish or abort the git am in progress before committing.'
    )
    expect(HOST_COPY.noMergeInProgress).toBe('There is no merge in progress.')
    expect(HOST_COPY.rebaseStateChanged).toBe('Rebase state changed while checking.')
  })

  it.each(ZH_HANT)('reads %s in the UI language', async (code, zhHant) => {
    expect(hostCopyCodedText(code, HOST_COPY[code])).toBe(HOST_COPY[code])
    await setRendererUiLanguage('zh-Hant')
    expect(hostCopyCodedText(code, HOST_COPY[code])).toBe(zhHant)
  })

  it('shows the host English with no code, an unknown code, or git output', async () => {
    await setRendererUiLanguage('zh-Hant')
    expect(hostCopyCodedText(undefined, HOST_COPY.noMergeInProgress)).toBe(
      HOST_COPY.noMergeInProgress
    )
    expect(hostCopyCodedText('someFutureCode', 'future English')).toBe('future English')
    expect(hostCopyCodedText(undefined, 'error: pathspec did not match')).toBe(
      'error: pathspec did not match'
    )
  })

  it('words the base-and-title reason as the GitHub and GitLab hosts do', async () => {
    expect(hostedReviewCreateFailureMessage('base_and_title_required', 'github')).toBe(
      'Create PR failed: base branch and title are required.'
    )
    expect(hostedReviewCreateFailureMessage('base_and_title_required', 'gitlab')).toBe(
      'Create MR failed: base branch and title are required.'
    )
    await setRendererUiLanguage('zh-Hant')
    expect(hostedReviewCreateFailureMessage('base_and_title_required', 'github')).toBe(
      '建立 PR 失敗：必須提供基底分支和標題。'
    )
  })
})
