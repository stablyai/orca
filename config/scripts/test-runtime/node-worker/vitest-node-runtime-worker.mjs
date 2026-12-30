import { init, runBaseTests, setupEnvironment } from 'vitest/worker'
import {
  decodeNodeRuntimeMessage,
  encodeNodeRuntimeMessage
} from './vitest-node-runtime-ipc-codec.mjs'

if (!process.send) {
  throw new Error('Node Vitest worker requires an IPC channel')
}
const send = process.send.bind(process)

init({
  post: (response) => send(response),
  on: (callback) => process.on('message', callback),
  off: (callback) => process.off('message', callback),
  serialize: encodeNodeRuntimeMessage,
  deserialize: decodeNodeRuntimeMessage,
  teardown: () => process.removeAllListeners('message'),
  runTests: async (state, traces) => {
    const { config, ctx, rpc } = state
    if (
      !config.watch &&
      config.fsModuleCache &&
      config.experimental.viteModuleRunner &&
      ctx.environment.name === 'node'
    ) {
      // Vitest sends cached paths in one request once the test's imports are known.
      const files = ctx.files.map((file) => file.filepath)
      try {
        await rpc.prewarmModuleGraph('ssr', files)
      } catch {
        // Normal imports still report any transform error.
      }
    }
    return runBaseTests('run', state, traces)
  },
  collectTests: (state, traces) => runBaseTests('collect', state, traces),
  setup: setupEnvironment
})
