import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
test('starts without imports and refuses an unknown selection', async ()=>{
  const worker=await mountWorker(main,{host:mockHost({})})
  assert.deepEqual(await worker.request('saved'),[])
  let failed=false
  try { await worker.request('add',{key:'missing',target:''}) } catch { failed=true }
  assert.deepEqual(failed,true)
  await worker.deactivate()
})
test('imports a selected session once and resumes in the chosen workspace',async ()=>{
  const host=mockHost({results:{
    'workspace.list':{workspaces:[{id:'w',name:'Demo',path:'C:/demo',kind:'folder',branch:null,hostId:'local'}],truncated:false,statusTruncated:false},
    'agent.listSessions':{sessions:[{sessionId:'fixture',agent:'codex',hostId:'local',title:'Demo conversation',workspaceId:null,branch:null,createdAt:null,updatedAt:1,messageCount:1,totalTokens:0,running:false}],truncated:false},
    'agent.resume':{started:true,terminalId:'t'}
  }})
  const worker=await mountWorker(main,{host})
  const data=await worker.request('scan') as {entries:{key:string;id:string}[]}
  assert.deepEqual((data as any).notes,[])
  const key=data.entries.find(e=>e.id==='fixture')!.key
  await Promise.all([worker.request('add',{key,target:'w'}),worker.request('add',{key,target:'w'})])
  assert.deepEqual((await worker.request('saved') as unknown[]).length,1)
  assert.deepEqual(await worker.request('resume',{key}),true)
  assert.deepEqual(host.callsOf('agent.resume'),[{workspaceId:'w',agent:'codex',sessionId:'fixture'}])
  assert.deepEqual(worker.refusals,[])
})


import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chatgptEntries, readChatgpt, transcript } from './chatgpt'
const fixture = {
  id:'chat-1', title:'Exported chat', current_node:'last',
  mapping: {
    root:{parent:null,children:['first']},
    first:{parent:'root',children:['last','alternate'],message:{author:{role:'user'},content:{parts:['Question']}}},
    last:{parent:'first',children:[],message:{author:{role:'assistant'},content:{parts:['Current answer']}}},
    alternate:{parent:'first',children:[],message:{author:{role:'assistant'},content:{parts:['Discarded branch']}}}
  }
}
test('ChatGPT transcript follows selected branch and ignores alternate answer',()=>{
  const text=transcript(fixture)
  assert.deepEqual(text.includes('Question') && text.includes('Current answer'),true)
  assert.deepEqual(text.includes('Discarded branch'),false)
})
test('ChatGPT split export scans, previews and starts new Codex session with selected history',async ()=>{
  const dir=await mkdtemp(join(tmpdir(),'orca-chatgpt-fixture-'))
  const files=[join(dir,'conversations-001.json'),join(dir,'conversations-002.json')]
  try {
    await writeFile(files[0],JSON.stringify([fixture]))
    await writeFile(files[1],JSON.stringify([{...fixture,id:'chat-2',title:'Second chat'},fixture]))
    const entries=await chatgptEntries(dir)
    assert.deepEqual(entries.length,2)
    assert.deepEqual((await readChatgpt(entries.find(e=>e.id==='chat-1')!)).includes('Current answer'),true)
    const host=mockHost({results:{
      'workspace.list':{workspaces:[{id:'w',name:'Demo',path:'C:/demo',kind:'folder',branch:null,hostId:'local'}],truncated:false,statusTruncated:false},
      'agent.listSessions':{sessions:[],truncated:false},
      'agent.launch':{terminalId:'new'}
    }})
    const worker=await mountWorker(main,{host})
    try {
      assert.deepEqual(await worker.request('setChatgptExport',{path:dir}),2)
      const scan=await worker.request('scan') as {entries:{key:string;id:string}[]}
      const key=scan.entries.find(e=>e.id==='chat-1')!.key
      assert.deepEqual(String(await worker.request('previewChatgpt',{key})).includes('Current answer'),true)
      await worker.request('add',{key,target:'w'})
      assert.deepEqual(await worker.request('resume',{key}),true)
      const calls=host.callsOf('agent.launch') as any[]
      assert.deepEqual(calls.length,1)
      assert.deepEqual(calls[0].agent,'codex')
      assert.deepEqual(calls[0].workspaceId,'w')
      assert.deepEqual(calls[0].prompt.includes('Current answer'),true)
      assert.deepEqual(calls[0].prompt.includes('Discarded branch'),false)
      assert.deepEqual(worker.refusals,[])
    } finally {await worker.deactivate()}
  } finally {for(const f of files) await unlink(f).catch(()=>{}); await rmdir(dir)}
})
