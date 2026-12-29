import { relative } from 'node:path'

// macOS freezes the main process on an open directory fs.watch while its file event service restarts.
// These never open one on macOS main: Windows or Linux only, single files, or another process.
const allowed = new RegExp(
  `^src/(?:${[
    'main/filesystem/watcher-process/.*',
    'main/bots/skills/bot-own-skills-watch', // Copied skills exist only on Windows.
    'main/runtime/files/watch/windows-file-watch',
    'main/orcad/browser-providers/windows-install-lock-watch',
    'main/orcad/host-lifecycle/managed-stop/orcad-stop-request-listener', // Headless server only.
    'main/daemon/admission/host-terminal-policy-watch', // Terminal daemon process.
    'main/theme/external-palette-watcher', // Linux only.
    'main/ipc/filesystem/reads/local-log-tail', // One file.
    'main/antigravity/transcripts/antigravity-turn-retries', // One file.
    'shared/agent-hook-listener/transcripts/transcript-native-watcher' // One file on macOS.
  ].join('|')})\\.ts$|\\.test(?:-support)?\\.`
)
const message =
  'Use watchDirectoryEntries: a directory fs.watch can freeze the main process on macOS.'

export default {
  meta: { name: 'main-directory-watch-guard' },
  rules: {
    'no-main-fs-watch': {
      create(context) {
        if (allowed.test(relative(context.cwd, context.filename).replaceAll('\\', '/'))) {
          return {}
        }
        return {
          ImportSpecifier(node) {
            if (node.imported.name === 'watch' && /^(?:node:)?fs$/.test(node.parent.source.value)) {
              context.report({ node, message })
            }
          },
          'CallExpression[callee.object.name="fs"][callee.property.name="watch"]'(node) {
            context.report({ node, message })
          }
        }
      }
    }
  }
}
