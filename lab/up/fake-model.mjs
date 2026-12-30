// LAB ONLY. A stand-in for a model: streams the same text and asks for one harmless command per turn, so a real agent draws its real screen.
const TURNS = +(process.argv[2] ?? 60)
const turns = {}
const more = (m) => {
  const k = JSON.stringify(m.input?.[0] ?? m.messages?.[0] ?? '').slice(0, 4000)
  turns[k] = (turns[k] ?? 0) + 1
  return turns[k] < TURNS
}
import http from 'node:http'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const para = (i) =>
  `## Step ${i}\n\nI looked at \`src/file${i}.ts\` and **found** the cause: the _buffer_ is read twice.\n\n- first, open [the docs](https://example.com/${i})\n- then run \`pnpm test\`\n\n\`\`\`ts\nexport function step${i}(a: number, b: string): string {\n  const total = a + ${i} // count\n  return \`\${b}-\${total}\`\n}\n\`\`\`\n\n| name | value |\n|---|---|\n| 漢字 | ${i} |\n| emoji 🎉 | ok |\n\n`
let turn = 0
http
  .createServer(async (q, s) => {
    let b = ''
    for await (const c of q) {
      b += c
    }
    let m = {}
    try {
      m = JSON.parse(b)
    } catch {}
    if (q.url.includes('/responses')) {
      s.writeHead(200, { 'content-type': 'text/event-stream' })
      const ev = (t, d) => s.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`)
      const id = `r${++turn}`,
        tool = more(m)
      ev('response.created', { response: { id } })
      {
        const item = { type: 'message', id: `n${id}`, role: 'assistant', content: [] }
        ev('response.output_item.added', { output_index: 0, item })
        let full = ''
        for (let i = 1; i <= 4; i++) {
          for (const w of para(i).match(/[\s\S]{1,14}/g)) {
            full += w
            ev('response.output_text.delta', {
              item_id: `n${id}`,
              output_index: 0,
              content_index: 0,
              delta: w
            })
            await wait(4)
          }
        }
        ev('response.output_item.done', {
          output_index: 0,
          item: { ...item, content: [{ type: 'output_text', text: full }] }
        })
      }
      if (tool) {
        const names = (m.tools ?? []).map((t) => t.name)
        const nm = names.find((n) => /exec_command|shell/.test(n)) ?? 'exec_command'
        const args =
          nm === 'exec_command' ? { cmd: 'node --version' } : { command: ['node', '--version'] }
        const item = {
          type: 'function_call',
          id: `f${id}`,
          call_id: `c${id}`,
          name: nm,
          arguments: JSON.stringify(args)
        }
        ev('response.output_item.added', { output_index: 0, item })
        ev('response.output_item.done', { output_index: 0, item })
      }
      ev('response.completed', {
        response: {
          id,
          usage: {
            input_tokens: 10,
            input_tokens_details: null,
            output_tokens: 10,
            output_tokens_details: null,
            total_tokens: 20
          }
        }
      })
      return s.end()
    }
    if (!q.url.includes('/messages') || q.url.includes('count_tokens')) {
      s.writeHead(200, { 'content-type': 'application/json' })
      return s.end(JSON.stringify(q.url.includes('count') ? { input_tokens: 10 } : { data: [] }))
    }
    const big = (m.tools?.length ?? 0) > 3,
      tool = big && more(m)
    const usage = { input_tokens: 10, output_tokens: 10 },
      id = `msg_${++turn}`
    if (!m.stream) {
      s.writeHead(200, { 'content-type': 'application/json' })
      return s.end(
        JSON.stringify({
          id,
          type: 'message',
          role: 'assistant',
          model: m.model,
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          usage
        })
      )
    }
    s.writeHead(200, { 'content-type': 'text/event-stream' })
    const ev = (t, d) => s.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`)
    ev('message_start', {
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model: m.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage
      }
    })
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    for (let i = 1; i <= (big ? 4 : 0); i++) {
      for (const w of para(i).match(/[\s\S]{1,14}/g)) {
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: w } })
        await wait(4)
      }
    }
    if (!big) {
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } })
    }
    ev('content_block_stop', { index: 0 })
    if (tool) {
      ev('content_block_start', {
        index: 1,
        content_block: { type: 'tool_use', id: `toolu_${turn}`, name: 'Bash', input: {} }
      })
      ev('content_block_delta', {
        index: 1,
        delta: {
          type: 'input_json_delta',
          partial_json: JSON.stringify({ command: 'node --version', description: 'List files' })
        }
      })
      ev('content_block_stop', { index: 1 })
    }
    ev('message_delta', {
      delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 10 }
    })
    ev('message_stop', {})
    s.end()
  })
  .listen(8099, '127.0.0.1')
