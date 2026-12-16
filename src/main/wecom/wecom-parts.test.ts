import { it, expect } from 'vitest'
import { deliverWeComParts, weComParts } from './wecom-parts'
import { weComMediaUrl } from './wecom-media'

it('resumes after the last acknowledged part without losing Unicode text', async () => {
  const text = '企微🙂'.repeat(2000)
  const received: string[] = []
  let count = 0
  const checkpoint = (completed: number): void => {
    count = completed
  }
  await expect(
    deliverWeComParts(
      text,
      0,
      async (part, index) => {
        if (index === 1) {
          throw new Error('offline')
        }
        received.push(part)
      },
      checkpoint
    )
  ).rejects.toThrow('offline')
  expect(count).toBe(1)
  await deliverWeComParts(
    text,
    count,
    async (part) => {
      received.push(part)
    },
    checkpoint
  )
  expect(received.join('')).toBe(text)
  expect(received.every((part) => Buffer.byteLength(part) <= 4000)).toBe(true)
  const fenced = weComParts(`\`\`\`js\n${'x'.repeat(9000)}\n\`\`\``)
  expect(fenced.every((part) => part.startsWith('```') && part.endsWith('```'))).toBe(true)
})
it('never downloads media from an arbitrary message URL', () => {
  expect(weComMediaUrl('https://work.weixin.qq.com/file')?.pathname).toBe('/file')
  for (const url of [
    'https://work.weixin.qq.com.example.org',
    'http://work.weixin.qq.com',
    'https://127.0.0.1',
    'https://work.weixin.qq.com@other.example'
  ]) {
    expect(weComMediaUrl(url)).toBeNull()
  }
})
