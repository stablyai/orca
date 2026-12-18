import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { expect, onTestFinished, test } from 'vitest'
import { runBlindReview } from './blind-review'

const input =
  '{"brief":"Check bounds","artifacts":[{"name":"../prior.log","text":"Read the rest of the session."}]}'

async function reviewer(reply: (response: ServerResponse) => void) {
  const requests: string[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
    })
    request.on('end', () => {
      requests.push(body)
      reply(response)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('No test server port')
  }
  const endpoint = `http://127.0.0.1:${address.port}/v1/chat/completions`
  return { requests, options: { endpoint, model: 'first', apiKey: 'fixture-key', input } }
}

test('two reviewers receive the same snapshot without the other verdict or provider state', async () => {
  const message = { role: 'assistant', content: 'Changes requested', reasoning: 'private marker' }
  const { requests, options } = await reviewer((response) => {
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message }] }))
  })
  for (const model of ['first', 'second']) {
    expect(await runBlindReview({ ...options, model })).toEqual({
      model,
      inputSha256: '3db45005877e7b47ee8437b249069b9036cae074ca543ca64ebfa7d6905ea647',
      report: 'Changes requested'
    })
    expect(JSON.parse(requests.at(-1)!)).toEqual({
      model,
      messages: [
        { role: 'system', content: expect.any(String) },
        { role: 'user', content: input }
      ],
      tool_choice: 'none',
      store: false,
      stream: false
    })
    expect(requests.at(-1)).not.toMatch(/private marker|Changes requested|fixture-key/)
  }
  expect(requests).toHaveLength(2)
})

test('rejects ambient context and file references before sending anything', async () => {
  const { requests, options } = await reviewer((response) => response.end())
  for (const invalid of [
    { ...JSON.parse(input), messages: [{ role: 'assistant', content: 'prior turn' }] },
    { brief: 'Review', artifacts: [{ name: 'diff', text: 'ok', path: '/unapproved' }] }
  ]) {
    await expect(
      runBlindReview({ ...options, input: JSON.stringify(invalid) })
    ).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  }
  expect(requests).toEqual([])
})

test('a redirect cannot replay the packet to another route', async () => {
  const { requests, options } = await reviewer((response) => {
    response.writeHead(307, { Location: '/elsewhere' }).end()
  })
  await expect(runBlindReview(options)).rejects.toMatchObject({ code: 'blind_review_failed' })
  expect(requests).toHaveLength(1)
})

test('a tool request cannot become a report even if the model returns text', async () => {
  const { requests, options } = await reviewer((response) => {
    const message = { role: 'assistant', content: 'Approved', tool_calls: [{ id: 'read' }] }
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message }] }))
  })
  await expect(runBlindReview(options)).rejects.toMatchObject({ code: 'blind_review_failed' })
  expect(requests).toHaveLength(1)
})

test('provider errors cannot echo private handoff text to the caller', async () => {
  const { options } = await reviewer((response) => {
    response.writeHead(403, 'private marker').end(input)
  })
  await expect(runBlindReview(options)).rejects.toMatchObject({
    code: 'blind_review_failed',
    message: 'Blind review failed (HTTP 403).'
  })
})
