// a published version starts in this round: usage data off before anything else
import { noUsage } from '../../no-usage.mjs'
noUsage()
const { run } = await import('../../split-move.mjs')
await run('older')
