import type { Translate } from '@/i18n/use-translate'
import type { UsageLimitRowWordsInput } from './native-chat-usage-limit-row-words'

export function accountWaitWords(input: UsageLimitRowWordsInput, t: Translate) {
  const recovery = input.accountRecovery
  const { accountBackAt, formatAccountTime } = input
  if (recovery?.kind === 'all-spent') {
    if (accountBackAt !== undefined && formatAccountTime) {
      const key = 'components.native-chat.usageLimitActions.allAccountsSpentUntil'
      return {
        text: t(
          'components.native-chat.usageLimitActions.allAccountsSpentUntil',
          'All {{agent}} accounts are out · first back {{time}}',
          {
            agent: input.agent,
            time: formatAccountTime(accountBackAt, key, true)
          }
        ),
        tooltip: formatAccountTime(accountBackAt, key)
      }
    }
    return {
      text: t(
        'components.native-chat.usageLimitActions.allAccountsSpent',
        'All {{agent}} accounts are out',
        { agent: input.agent }
      ),
      tooltip: null
    }
  }
  if (recovery?.kind === 'next-spent' && accountBackAt !== undefined && formatAccountTime) {
    const key = 'components.native-chat.usageLimitActions.accountOutOfQuota'
    return {
      text: t(
        'components.native-chat.usageLimitActions.accountOutOfQuota',
        '{{account}} is out of quota until {{time}}',
        {
          account: recovery.nextSpent.label,
          time: formatAccountTime(accountBackAt, key, true)
        }
      ),
      tooltip: formatAccountTime(accountBackAt, key)
    }
  }
  if (recovery?.kind === 'blocked') {
    return {
      text: t(
        'components.native-chat.usageLimitActions.accountUnavailable',
        'This chat cannot move to another account. Hand it off to another agent instead.'
      ),
      tooltip: null
    }
  }
  return null
}
