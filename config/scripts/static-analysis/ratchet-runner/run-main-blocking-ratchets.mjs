import { stop as stopEsbuild } from 'esbuild'
import { countEventLoopSources } from '../process-boundaries/event-loop-source-facts.mjs'
import { readEventLoopSources } from '../process-boundaries/main-blocking-import-graph.mjs'
import {
  checkMainBlockingApi,
  countBlockingApis
} from '../ratchets/runtime-lifecycle/check-main-blocking-api-ratchet.mjs'
import {
  checkMainBlockingHelper,
  collectMainBlockingHelperUses,
  HELPER_DEPTH
} from '../ratchets/runtime-lifecycle/check-main-blocking-helper-ratchet.mjs'
import {
  checkMainSyncFs,
  collectMainSyncFsCounts
} from '../ratchets/runtime-lifecycle/check-main-sync-fs-ratchet.mjs'

const root = process.cwd()
const sources = await readEventLoopSources(root)
await stopEsbuild()
const counts = await countEventLoopSources(root, sources, import.meta.filename, async () => ({
  syncFs: await collectMainSyncFsCounts(root, sources),
  api: countBlockingApis(sources),
  helpers: await collectMainBlockingHelperUses(root, HELPER_DEPTH, sources)
}))

const fsResult = checkMainSyncFs(root, undefined, counts.syncFs)
const apiResult = checkMainBlockingApi(root, undefined, counts.api)
const helperResult = checkMainBlockingHelper(root, undefined, counts.helpers)
if (fsResult || apiResult || helperResult) {
  process.exitCode = 1
}
