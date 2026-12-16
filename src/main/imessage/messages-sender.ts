import { runProcess } from '@orca/process-host'
import { canonicalPeer, participantPattern } from '../../shared/imessage-address'
import type { IMessageProblem } from '../../shared/connector-imessage-contract'
import type { SelfChat } from './imessage-state'
import type { Send } from './selfchat-engine'
import { requireIMessageHost } from './imessage-switch'

const SEND_SELF_CHAT_APPLESCRIPT = `use framework "Foundation"
use scripting additions
on run
  set inputData to current application's NSFileHandle's fileHandleWithStandardInput()'s readDataToEndOfFile()
  set payload to current application's NSJSONSerialization's JSONObjectWithData:inputData options:0 |error|:(missing value)
  set handlePattern to (payload's objectForKey:"handlePattern") as text
  set expectedAccount to (payload's objectForKey:"accountId") as text
  set targetChatGuid to (payload's objectForKey:"chatGuid") as text
  set filePath to payload's objectForKey:"filePath"
  if filePath is not missing value then set targetFile to (POSIX file (filePath as text)) as alias
  tell application "Messages"
    if not running then launch
    considering case, diacriticals, hyphens, punctuation, white space
      set exactChats to (every chat whose id is targetChatGuid)
      if (count of exactChats) is not 1 then error number 1001
      set candidateChat to item 1 of exactChats
      if (id of candidateChat as text) is not targetChatGuid then error number 1001
      set candidateAccount to account of candidateChat
      if (service type of candidateAccount) is not iMessage then error number 1002
      if (enabled of candidateAccount) is not true then error number 1003
      if (id of candidateAccount as text) is not expectedAccount then error number 1004
      set chatParticipants to participants of candidateChat
      if (count of chatParticipants) is not 1 then error number 1005
      set actualHandle to current application's NSString's stringWithString:(handle of item 1 of chatParticipants as text)
      set matched to (actualHandle's lowercaseString())'s rangeOfString:handlePattern options:(current application's NSRegularExpressionSearch)
      if (|length| of matched) is 0 then error number 1006
      set marker to current application's NSString's stringWithString:"ORCA_SEND_STARTED"
      current application's NSFileHandle's fileHandleWithStandardError()'s writeData:(marker's dataUsingEncoding:4)
      if filePath is not missing value then
        send targetFile to candidateChat
      else
        send ((payload's objectForKey:"text") as text) to candidateChat
      end if
    end considering
  end tell
  return ""
end run`

export async function runMessagesSend(
  { address, accountId, chatGuid }: SelfChat,
  payload: { text: string } | { filePath: string },
  timeoutMs: number
): Promise<void | IMessageProblem | 'permission' | 'rejected' | 'timeout'> {
  requireIMessageHost()
  if (canonicalPeer(address) !== address) {
    return 'chat'
  }
  const result = await runProcess({
    program: '/usr/bin/osascript',
    args: ['-e', SEND_SELF_CHAT_APPLESCRIPT],
    input: JSON.stringify({
      address,
      handlePattern: participantPattern(address),
      accountId,
      chatGuid,
      ...payload
    }),
    timeoutMs,
    maxOutputBytes: 4096
  })
  if (!result.timedOut && result.code === 0) {
    return
  }
  if (result.timedOut) {
    return 'timeout'
  }
  if (result.stderrTruncated || result.stderr.includes('ORCA_SEND_STARTED')) {
    throw new Error('IMESSAGE_DELIVERY_UNKNOWN')
  }
  const err = result.stderr
  return /-174[34]/.test(err)
    ? 'permission'
    : /\(-1700\)|\(-43\)/.test(err)
      ? 'rejected'
      : /\(100[156]\)/.test(err)
        ? 'chat'
        : /\(100[234]\)/.test(err)
          ? 'account'
          : 'not-ready'
}

export const sendSelfChat: Send = async (target, text) => {
  const outcome = await runMessagesSend(target, { text }, 15_000)
  if (outcome === 'timeout') {
    throw new Error('IMESSAGE_DELIVERY_UNKNOWN')
  }
  return outcome === 'rejected' ? 'not-ready' : outcome
}
