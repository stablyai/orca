import { relative } from 'node:path'

// macOS freezes the main process on an open directory fs.watch while its file event service restarts.
// Except the Google key watch, these never open one on macOS main: Windows or Linux only, single files, or another process.
const allowed = new RegExp(
  `^src/(?:${[
    'main/filesystem/watcher-process/.*',
    'main/bots/skills/bot-own-skills-watch', // Copied skills exist only on Windows.
    'main/runtime/files/watch/windows-file-watch',
    'main/orcad/browser-providers/windows-install-lock-watch',
    'main/orcad/host-lifecycle/managed-stop/orcad-stop-request-listener', // Headless server only.
    'main/daemon/admission/host-terminal-policy-watch', // Terminal daemon process.
    'main/theme/external-palette-watcher', // Linux only.
    'main/google/google-key-download-watch', // Opens on macOS too, but only while a setup waits for its key file.
    'main/ipc/filesystem/reads/local-log-tail', // One file.
    'main/antigravity/transcripts/antigravity-turn-retries', // One file.
    'shared/agent-hook-listener/transcripts/transcript-native-watcher' // One file on macOS.
  ].join('|')})\\.ts$|\\.test(?:-support)?\\.`
)
const message =
  'Poll, or use watchDirectoryEntries: a directory fs.watch can freeze the main process on macOS.'

export default {
  meta: { name: 'main-directory-watch-guard' },
  rules: {
    'no-main-fs-watch': {
      create(context) {
        if (allowed.test(relative(context.cwd, context.filename).replaceAll('\\', '/'))) {
          return {}
        }
        const bindings = new Set()
        return {
          ImportDeclaration(node) {
            if (!/^(?:node:)?fs(?:\/promises)?$/.test(node.source.value)) {
              return
            }
            for (const specifier of node.specifiers) {
              const name = specifier.imported?.name ?? 'default'
              if (name === 'watch') {
                context.report({ node: specifier, message })
              } else if (name === 'default' || name === 'promises') {
                bindings.add(specifier.local.name)
              }
            }
          },
          'CallExpression[callee.property.name="watch"]'(node) {
            const { object } = node.callee
            const receiver = object.property?.name === 'promises' ? object.object : object
            if (bindings.has(receiver.name)) {
              context.report({ node, message })
            }
          }
        }
      }
    }
  }
}
