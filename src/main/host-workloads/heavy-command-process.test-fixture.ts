import { appendFile, access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { HeavyCommandQueue } from './heavy-command-queue'
import { readHeavyCommandOwner } from './heavy-command-owner'

const [directory, name] = process.argv.slice(2)
if (!directory || !name) {
  throw new Error('Missing fixture directory or worker name')
}
const queue = await HeavyCommandQueue.open({
  directory,
  database: join(directory, 'queue.sqlite'),
  policy: null
})
const lease = await queue.enqueue({
  owner: await readHeavyCommandOwner(),
  kind: 'test',
  label: name,
  cwd: directory
})
try {
  await writeFile(join(directory, `${name}.ready`), lease.id)
  while (
    !(await access(join(directory, 'go')).then(
      () => true,
      () => false
    ))
  ) {
    await delay(10)
  }
  while (!(await queue.admit(lease)).admitted) {
    await delay(10)
  }
  await queue.started(lease, process.pid)
  await appendFile(join(directory, 'events'), `+${name}\n`)
  await delay(100)
  await appendFile(join(directory, 'events'), `-${name}\n`)
} finally {
  await queue.release(lease)
  queue.close()
}
