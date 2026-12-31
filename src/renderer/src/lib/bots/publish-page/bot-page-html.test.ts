import { describe, expect, it } from 'vitest'
import { buildBotPage, type BotPageInput } from './bot-page-html'

const input: BotPageInput = {
  lang: 'en',
  labels: {
    untitled: 'Bot page',
    working: 'Working',
    waiting: 'Waiting',
    needsYou: 'Needs you',
    done: 'Done',
    itemTitles: 'Open items',
    automations: 'Automations',
    services: 'Connected services',
    madeAt: 'Page made'
  },
  name: 'Reviewer',
  avatar: { src: null, emoji: null },
  purpose: null,
  counts: null,
  itemTitles: null,
  automations: null,
  services: null,
  madeAt: null
}

// A published page is public: a hole here runs a stranger's markup or shows what the owner kept private.
describe('buildBotPage', () => {
  it('escapes every text and embeds no picture but an inline PNG', () => {
    const hostile = 'A & B <script>alert("1")\nit\'s'
    const safe = 'A &amp; B &lt;script&gt;alert(&quot;1&quot;) it&#39;s'
    const { html } = buildBotPage({
      ...input,
      name: hostile,
      avatar: { src: 'https://tracker.example/x.png', emoji: '<script>' },
      purpose: hostile,
      itemTitles: [hostile],
      automations: [hostile],
      services: [hostile]
    })
    expect(html).toContain(`<title>${safe}</title>`)
    expect(html).toContain(`<h1>${safe}</h1>`)
    expect(html).toContain(`<p>${safe}</p>`)
    expect(html.split(`<li>${safe}</li>`)).toHaveLength(4)
    expect(html).not.toMatch(/<script|<img|https?:/i)

    const quoted = buildBotPage({
      ...input,
      avatar: { src: 'data:image/png;base64,AAAA" onerror="alert(1)', emoji: null }
    })
    expect(quoted.html).not.toContain('onerror')
  })

  it('publishes no text that holds a secret', () => {
    const key = ['sk', 'ant', 'abcdefgh12345678'].join('-')
    const { html } = buildBotPage({
      ...input,
      purpose: `Deploys with ${key}`,
      itemTitles: [`Rotate ${key}`, 'Fix src/main/app.ts'],
      automations: ['Call https://mcp.example.com/sse?api_key=hunter2']
    })
    expect(html).toContain('<p>[…]</p>')
    expect(html).toContain('<li>[…]</li><li>Fix src/main/app.ts</li>')
    expect(html).not.toMatch(/abcdefgh12345678|hunter2/)

    const named = buildBotPage({
      ...input,
      name: 'Authorization: Bearer tulip',
      purpose: 'Signs in with password:\ntulip',
      itemTitles: ['password: tulip', 'Fix the password reset page'],
      automations: ['api_key=tulip']
    })
    expect(named.title).toBe('[…]')
    expect(named.html).toContain('<p>[…]</p>')
    expect(named.html).toContain('<li>[…]</li><li>Fix the password reset page</li>')
    expect(named.html).not.toContain('tulip')
  })
})
