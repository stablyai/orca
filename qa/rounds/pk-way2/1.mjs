// published v1.4.328, usage data off: "Move and restart" by click, does Orca come back by itself
import { only } from '../../packaged.mjs'
import { sleep } from '../../lib.mjs'
import { noUsage } from '../../no-usage.mjs'
noUsage()
globalThis.PACKED_TAG = 'ud-mv'
globalThis.PAGE_UP = async () => { await sleep(5000); await globalThis.PK.welcome() }
only('1.4.328', '00d3ccb67bc08b0945dc13c035ceaf2070c73e346dcdddff1a3d86acaa1e60bf')
const { runWays } = await import('../../worktree-move.mjs')
await runWays('packed')
