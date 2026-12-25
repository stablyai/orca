import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { realpath, mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activity, automation, board, pause, prompt, publish, setPrompt } from './knowledge.mjs'
import { readNote, saveNote } from './notes.mjs'
import { pending, reviewPrompt, finishReview } from './review.mjs'
import { extract } from './distill.mjs'

const temp = await mkdtemp(join(tmpdir(), 'knowledge-hooks-'))
const vault = join(temp, 'vault')
const workspace = join(temp, "Home's 工作区")
const other = join(temp, 'elsewhere')

let nightly = false
function hook(provider, name, id, extra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        join(import.meta.dirname, 'hook.mjs'),
        provider,
        workspace,
        vault,
        ...(nightly ? ['--nightly'] : [])
      ],
      { cwd: workspace }
    )
    let out = ''
    let errors = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    child.stderr.on('data', (chunk) => {
      errors += chunk
    })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code || errors) {
        reject(new Error(errors))
        return
      }
      resolve(JSON.parse(out))
    })
    child.stdin.end(
      JSON.stringify({ cwd: workspace, hook_event_name: name, session_id: id, ...extra })
    )
  })
}
const start = (provider, id, text = '检查订单查询', extra = {}) =>
  hook(provider, 'UserPromptSubmit', id, { prompt: text, ...extra })
const stop = (provider, id, text, extra = {}) =>
  hook(provider, 'Stop', id, { last_assistant_message: text, ...extra })

try {
  await mkdir(workspace)
  await mkdir(other)
  await setPrompt(vault, { text: '先核对订单状态' })
  await saveNote(vault, { id: 'orders', markdown: '订单查询。不要注入笔记的全部内容。' })
  const fact = '技术决策：订单查询统一采用联合索引。'
  assert.deepEqual(await start('codex', 'outside', '测试', { cwd: other }), {})
  await stop('codex', 'outside', fact, { cwd: other })
  await stop('claude', 'unpaired', fact)
  await start('claude', 'private', '#private 测试')
  await stop('claude', 'private', fact)
  assert.equal((await board(vault)).posts.length, 0)
  assert.equal((await activity(vault)).events.length, 0)
  assert.equal(extract('已完成账户初始化，密码是 test-only。'), null)
  assert.equal(extract('好的，明白了。'), null)
  assert.equal(extract('用户偏好每次都用中文回复。').kind, 'preference')
  assert.equal(extract('The root cause was a missing database index.').kind, 'lesson')
  assert.equal(extract('已修复缓存失效导致的多次重试。').kind, 'result')
  assert.equal(extract(`已完成订单迁移，${'明细'.repeat(160)}`).summary.length <= 160, true)
  console.log('PASS workspace isolation, opt-out, unpaired stops, private data and extraction')
  const initial = (await start('claude', 'one')).hookSpecificOutput.additionalContext
  assert.match(initial, /先核对订单状态/)
  assert.match(initial, /orders/)
  assert(!initial.includes('不要注入笔记'))
  await start('codex', 'two')
  await Promise.all([stop('claude', 'one', fact), stop('codex', 'two', fact.slice(0, -1))])
  const page = await board(vault)
  assert.equal(page.posts.length, 1)
  const decision = page.posts[0]
  assert.equal(decision.kind, 'decision')
  assert.deepEqual([decision.session, ...decision.sources].sort(), ['claude:one', 'codex:two'])
  const context = (await start('codex', 'next', '订单查询 PRIVATE_QUERY')).hookSpecificOutput
    .additionalContext
  assert.match(context, /联合索引/)
  await stop('codex', 'next', '已修复一个错误，API_KEY=test-only')
  const setting = await pause(vault, { paused: true })
  assert.deepEqual(await start('codex', 'paused'), {})
  await stop('codex', 'paused', '已完成回归验证，不应该入库。')
  await pause(vault, { paused: false, revision: setting.revision })
  assert.equal((await board(vault)).posts.length, 1)
  console.log('PASS concurrent duplicate merge, session provenance, pause and bounded retrieval')
  const posts = []
  for (let n = 0; n < 20; n++) {
    posts.push(
      await publish(
        vault,
        { summary: `已完成批次 ${n} 的数据迁移。`, session: 'codex:source' },
        'Codex'
      )
    )
  }
  const live = await board(vault)
  assert.equal(live.posts.length, 12)
  assert.equal(live.archived, 9)
  assert(live.posts.some((p) => p.id === decision.id))
  const old = await board(vault, live.nextBefore)
  assert.equal(old.posts.length, 9)
  assert.equal(new Set([...live.posts, ...old.posts].map((p) => p.id)).size, 21)
  const restored = await publish(
    vault,
    { summary: posts[0].summary, session: 'claude:new' },
    'Claude Code'
  )
  assert.equal(restored.id, posts[0].id)
  assert.equal((await board(vault)).archived, 9)
  assert.equal((await board(vault, undefined, decision.id)).posts[0].kind, 'decision')
  assert.equal((await prompt(vault)).text, '先核对订单状态')
  const dir = join(vault, '.knowledge')
  for (const name of await readdir(dir)) {
    assert(!name.startsWith('pending-'))
    assert(!/PRIVATE_QUERY|test-only/.test(await readFile(join(dir, name), 'utf8')))
  }
  console.log(
    'PASS archive, priority retention, stable citations, reactivation and no raw query or secret on disk'
  )
  const scope = await realpath(workspace)
  assert.deepEqual(await pending(vault, scope), [])
  nightly = true
  await start('claude', 'c1')
  await stop('claude', 'c1', '技术决策：采用分段提交机制避免阻塞。')
  await start('codex', 'c2')
  await stop('codex', 'c2', '已修复订单缓存失效后的重试问题。')
  const files = (await pending(vault, scope)).map((x) => x.file)
  assert.equal(files.length, 2)
  assert.deepEqual(await pending(vault, other), [])
  const paused = await pause(vault, { paused: true, revision: (await automation(vault)).revision })
  assert.deepEqual(await pending(vault, scope), [])
  await pause(vault, { paused: false, revision: paused.revision })
  for (const item of [
    { text: '无效', refs: [3] },
    { text: '密码是 test-only', refs: [1] }
  ]) {
    await assert.rejects(
      finishReview(vault, scope, files, JSON.stringify({ items: [item] }), 'codex:bad'),
      /Invalid review/
    )
  }
  const batch = (await start('codex', 'review', reviewPrompt)).hookSpecificOutput.additionalContext
  assert.match(batch, /^KNOWLEDGE_BATCH/)
  assert.match(batch, /分段提交/)
  assert.match(batch, /缓存失效/)
  assert.doesNotMatch(batch, /claude:|codex:|先核对订单状态|数据迁移/)
  const answer = JSON.stringify({
    items: [{ text: '分段提交和缓存重试应分别测试。', refs: [1, 2] }]
  })
  await stop('codex', 'review', answer)
  const digest = (await board(vault)).posts.find((p) => p.note?.startsWith('review-'))
  const note = await readNote(vault, digest.note)
  assert.match(note.markdown, /claude:c1/)
  assert.match(note.markdown, /codex:c2/)
  assert.equal(digest.automatic, false)
  assert.deepEqual(await pending(vault, scope), [])
  assert.deepEqual(await start('codex', 'idle', reviewPrompt), {})
  assert.equal((await activity(vault)).events[0].action, 'review')
  console.log(
    'PASS nightly opt-in, scope, pause, invalid output retry, source mapping and idle skip'
  )
} finally {
  await rm(temp, { recursive: true, force: true })
}
