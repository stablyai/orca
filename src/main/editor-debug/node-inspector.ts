// The worker can process commands while the main thread is paused. Only the parent has the other end of fd 3.
const inspectorWorker = String.raw`
import { Session } from 'node:inspector/promises'
import { parentPort, workerData } from 'node:worker_threads'
import { Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pipe = new Socket({ fd: 3, readable: true, writable: true })
const session = new Session()
session.connectToMainThread()
const scripts = new Map()
const methods = new Map([
  ['continue','Debugger.resume'], ['next','Debugger.stepOver'],
  ['in','Debugger.stepInto'], ['out','Debugger.stepOut']
])
const url = pathToFileURL(workerData.file).href
let entry=true
session.on('Debugger.scriptParsed', ({params}) => {
  if (params.url.startsWith('file:')) scripts.set(params.scriptId, fileURLToPath(params.url))
})
session.on('Debugger.paused', async ({params}) => {
  if (entry) {
    if (scripts.get(params.callFrames[0].location.scriptId) !== workerData.file) {
      await session.post('Debugger.stepInto')
      return
    }
    await session.post('Debugger.setBlackboxPatterns', {patterns:[]})
    entry = false
  }
  const frames = params.callFrames
  const stack = frames.slice(0,32).map(frame => ({
    file: (scripts.get(frame.location.scriptId) ?? frame.url).slice(0,4096),
    line: frame.location.lineNumber + 1,
    name: (frame.functionName || '<module>').slice(0,200)
  }))
  const scope = frames[0].scopeChain.find(item => ['local','script','module'].includes(item.type))
  const objectId = scope?.object.objectId
  const { result } = objectId ? await session.post('Runtime.getProperties', { objectId, ownProperties: true }) : {result:[]}
  const variables = result.slice(0,80).map(({name,value}) =>
    name.slice(0,100) + ' = ' + String(value?.description ?? value?.value ?? value?.type ?? '…').slice(0,240))
  pipe.write(JSON.stringify({stack,variables}) + '\n')
})
createInterface({input:pipe}).on('line', action => {
  if (methods.has(action)) session.post(methods.get(action))
})
await session.post('Debugger.enable')
await session.post('Debugger.setBlackboxPatterns', {patterns:['^(?!file:|data:)']})
for (const line of new Set(workerData.lines)) {
  await session.post('Debugger.setBreakpointByUrl', {url, lineNumber: line-1})
}
parentPort.postMessage('ready')
`

export function nodeInspectorFlags(lines: number[]): string[] {
  const worker = Buffer.from(inspectorWorker).toString('base64')
  const preload = `
    import { Worker } from 'node:worker_threads'
    import { once } from 'node:events'
    process.execArgv.splice(0, 2)
    const worker = new Worker(new URL('data:text/javascript;base64,${worker}'), {
      workerData: {file:process.argv[1], lines:${JSON.stringify(lines)}}, execArgv:[]
    })
    await once(worker, 'message')
    worker.unref()
    debugger
  `
  return ['--import', `data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`]
}
