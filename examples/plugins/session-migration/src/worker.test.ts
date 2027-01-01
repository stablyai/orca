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
