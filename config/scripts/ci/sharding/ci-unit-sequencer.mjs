import { relative } from 'node:path'
import RuntimeSequencer from '../../test-runtime/execution-policy/vitest-runtime-sequencer.mjs'
import {
  balanceFiles,
  compareIds,
  readTimingBaseline,
  writeAssignment
} from './ci-shard-assignment.mjs'

// Few files share a Node worker, so spreading them over every shard would leave nothing to share.
const NODE_SHARED_GROUP_SIZE = 16

const chunk = (items, size) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size)
  )

export default class TimingSequencer extends RuntimeSequencer {
  async shard(specs) {
    const { index, count } = this.ctx.config.shard
    const key = (spec) => relative(this.ctx.config.root, spec.moduleId).replaceAll('\\', '/')
    const baseline = readTimingBaseline('unit')
    const nodeShared = specs
      .filter((spec) => spec.project.name === 'node-runtime-shared')
      .map(key)
      .sort(compareIds)
    const assignment = balanceFiles(
      specs.map(key),
      count,
      baseline.timings,
      baseline.overheadMs,
      chunk(nodeShared, NODE_SHARED_GROUP_SIZE)
    )
    writeAssignment(process.env.ORCA_SHARD_MANIFEST ?? 'ci-shards/unit-assignment.json', {
      ...assignment,
      baselineSha256: baseline.baselineSha256,
      selectedShard: index
    })
    const selected = new Set(assignment.shards[index - 1].files)
    return specs.filter((spec) => selected.has(key(spec)))
  }
}
