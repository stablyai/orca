import { expect, it } from 'vitest'
import { prepareAnswerDelivery } from './lark-cards'

it('attaches an answer whose card only passes 30 KB once its quotes are escaped in the request', async () => {
  const markdown = '"'.repeat(9_000)
  const delivery = await prepareAnswerDelivery({ markdown })

  if (delivery.mode !== 'file_upload') {
    throw new Error('expected a preview card plus reply.md')
  }
  expect(delivery.fileBytes.toString()).toBe(markdown)
  const requestContent = JSON.stringify(JSON.stringify(delivery.summaryCard))
  expect(Buffer.byteLength(requestContent)).toBeLessThan(30 * 1024)
})

it('keeps the reply.md notice out of a code block that the cut leaves open', async () => {
  const markdown = `\`\`\`\n${'log line\n'.repeat(5_000)}\`\`\``
  const delivery = await prepareAnswerDelivery({ markdown })

  if (delivery.mode !== 'file_upload') {
    throw new Error('expected a preview card plus reply.md')
  }
  expect(delivery.fileBytes.toString()).toBe(markdown)
  const [answer, notice] = delivery.summaryCard.body.elements
  expect(answer.content).not.toContain('reply.md')
  expect(notice).toEqual({
    tag: 'markdown',
    content: '*(Full response attached as `reply.md`.)*'
  })
})
