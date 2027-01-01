import { expect, it } from 'vitest'
import { chatSharePick, sendChatSharePick, type ChatShare } from './chat-share-picks'

const away = () => Promise.reject(new Error('host is away'))
const pick = (...accountIds: string[]): ChatShare => ({ everyone: false, accountIds })

// Sent side by side, an older and wider list could arrive last and give a chat back to somebody unticked.
it('sends a chat’s next tick only once the one before was answered, also after a failure', async () => {
  const host: string[] = []
  const answers: { answer: () => void; fail: () => void }[] = []
  const tick = (key: string, ...accountIds: string[]) => {
    return sendChatSharePick(
      key,
      pick(...accountIds),
      () => {
        host.push(`${key}:${accountIds.join('+')}`)
        return new Promise<void>((resolve, reject) => {
          answers.push({ answer: resolve, fail: () => reject(new Error('host is away')) })
        })
      },
      away
    )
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

// The next tick is built from this, so a wrong one takes the chat from somebody or gives it back.
it('shows what the host has after a failed tick, else what it last took', async () => {
  await sendChatSharePick('kept', pick('ben'), () => Promise.resolve(), away)
  const refused = sendChatSharePick('kept', pick('ben', 'kai'), away, away)
  expect(chatSharePick('kept')?.accountIds).toEqual(['ben', 'kai'])
  await expect(refused).rejects.toThrow('host is away')
  expect(chatSharePick('kept')?.accountIds).toEqual(['ben'])

  // Taken, and only the answer got lost.
  let answer = (_now: ChatShare): void => {}
  const asked = () => new Promise<ChatShare>((resolve) => (answer = resolve))
  await expect(sendChatSharePick('kept', pick('kai'), away, asked)).rejects.toThrow('host is away')
  expect(chatSharePick('kept')?.accountIds).toEqual(['ben'])
  answer(pick('kai'))
  await expect.poll(() => chatSharePick('kept')?.accountIds).toEqual(['kai'])

  // An answer that comes after the next tick says nothing about it.
  await expect(sendChatSharePick('kept', pick(), away, asked)).rejects.toThrow('host is away')
  await sendChatSharePick('kept', pick('lea'), () => Promise.resolve(), away)
  answer(pick())
  await new Promise((resolve) => setTimeout(resolve))
  expect(chatSharePick('kept')?.accountIds).toEqual(['lea'])
})
