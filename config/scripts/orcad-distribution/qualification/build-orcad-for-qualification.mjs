import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildOrcadNode } from '../prebuilds/build-orcad-node.mjs'
import { currentTarget } from '../prebuilds/server-build-target.mjs'
import { buildOrcadNodeJavaScript } from '../server-bundle/orcad-node-javascript.mjs'

const sharedJavaScript = join(process.env.RUNNER_TEMP, 'orcad-qualification-javascript')
if (process.argv[2] === 'javascript') {
  // Refuse to mix bundles from different checkouts.
  mkdirSync(sharedJavaScript)
  await buildOrcadNodeJavaScript(sharedJavaScript)
} else if (process.argv[2] === 'assemble') {
  await buildOrcadNode({
    target: currentTarget(),
    outputDir: join(process.cwd(), 'out', 'orcad'),
    sharedJavaScript
  })
} else {
  throw new Error('Expected javascript or assemble')
}
