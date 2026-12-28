// Stand-in for the Windows GitHub CLI: answers one Copilot question from a made-up account, everything else as "not logged in". Never opens a connection
const fs = require('node:fs'), path = require('node:path'), dir = path.dirname(process.execPath), a = process.argv.slice(2), copilot = a[0] === 'api' && a.some((x) => /copilot_internal\/user/.test(x))
const mode = (() => { try { return fs.readFileSync(path.join(dir, 'gh-mode.txt'), 'utf8').trim() } catch { return 'ok' } })()
fs.appendFileSync(path.join(dir, 'gh-calls.jsonl'), JSON.stringify({ t: Date.now(), copilot, mode, args: a.join(' ').slice(0, 300) }) + '\n')
if (a[0] === '--version') { console.log('gh version 2.80.0 (qa stand-in)'); process.exit(0) }
if (!copilot) { console.error('You are not logged into any GitHub hosts. To log in, run: gh auth login'); process.exit(1) }
if (mode === 'refused') { console.error('gh: Bad credentials (HTTP 401)'); process.exit(1) }
const q = { entitlement: 300, remaining: mode === 'later' ? 123 : 189, percent_remaining: mode === 'later' ? 41 : 63, has_quota: true, unlimited: false }
console.log(JSON.stringify({ login: 'qa-copilot', access_type_sku: 'qa_sku', copilot_plan: 'individual_pro', quota_reset_date_utc: new Date(Date.now() + 12 * 86400000).toISOString(), quota_snapshots: { premium_interactions: q } }))
