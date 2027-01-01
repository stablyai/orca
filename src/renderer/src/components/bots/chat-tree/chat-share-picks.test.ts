import { expect, it } from 'vitest'
import { chatSharePick, sendChatSharePick, type ChatShare } from './chat-share-picks'

// Sent side by side, an older and wider list could arrive last and give a chat back to somebody unticked.
it('sends a chat’s next tick only once the one before was answered, also after a failure', async () => {
  const host: string[] = []
  const answers: { answer: () => void; fail: () => void }[] = []
  const tick = (key: string, ...accountIds: string[]) => {
    const pick: ChatShare = { everyone: false, accountIds }
    return sendChatSharePick(key, pick, () => {
      host.push(`${key}:${accountIds.join('+')}`)
      return new Promise<void>((resolve, reject) => {
        answers.push({ answer: resolve, fail: () => reject(new Error('host is away')) })
      })
    })
  }
  const first = tick('chat', 'ben')
  const second = tick('chat', 'ben', 'lea')
  const third = tick('chat', 'kai')
  const other = tick('other', 'lea')
  await Promise.resolve()
  await Promise.resolve()
  expect(host).toEqual(['chat:ben', 'other:lea'])
  expect(chatSharePick('chat')?.accountIds).toEqual(['kai'])

  answers[0]!.answer()
  await first
  await expect.poll(() => host.length).toBe(3)
  answers[2]!.fail()
  await expect(second).rejects.toThrow('host is away')
  // The failed one was not the last tick, so that stays.
  expect(chatSharePick('chat')?.accountIds).toEqual(['kai'])
  await expect.poll(() => host.length).toBe(4)
  expect(host).toEqual(['chat:ben', 'other:lea', 'chat:ben+lea', 'chat:kai'])
  answers[3]!.answer()
  answers[1]!.answer()
  await Promise.all([third, other])
})

// Without it, the next tick would be built from a list without Ben and take the chat from him.
it('goes back to what the host last took when a tick fails', async () => {
  const pick = (...accountIds: string[]): ChatShare => ({ everyone: false, accountIds })
  await sendChatSharePick('kept', pick('ben'), () => Promise.resolve())
  const listed = {}
  const fail = () => Promise.reject(new Error('no'))
  const refused = sendChatSharePick('kept', pick('ben', 'kai'), fail, listed)
  expect(chatSharePick('kept', listed)?.accountIds).toEqual(['ben', 'kai'])
  await expect(refused).rejects.toThrow('no')
  expect(chatSharePick('kept', listed)?.accountIds).toEqual(['ben'])
  // The host may have taken it before the answer got lost, so a list read since then counts.
  expect(chatSharePick('kept', {})).toBeUndefined()
})
