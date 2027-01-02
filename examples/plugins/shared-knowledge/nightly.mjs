import { realpath } from 'node:fs/promises'
import { pending, reviewPrompt } from './review.mjs'

const [action, workspace, root] = process.argv.slice(2)
if (action === 'prompt') {
  console.log(reviewPrompt)
} else if (action === 'check' && workspace && root) {
  const scope = await realpath(workspace)
  if ((await realpath(process.cwd())) !== scope || !(await pending(root, scope)).length) {
    process.exitCode = 1
  }
} else {
  throw new Error('Usage: node nightly.mjs prompt | check WORKSPACE VAULT')
}
