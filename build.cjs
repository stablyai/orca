const fs=require('fs'),path=require('path')
const out=process.env.OUT || 'out/main/replay.cjs'
const dir=__dirname
require('esbuild').build({stdin:{contents:fs.readFileSync(path.join(dir,'replay.ts'),'utf8'),resolveDir:dir,loader:'ts'},bundle:true,platform:'node',target:'node22',format:'cjs',packages:'external',alias:{"src":path.resolve("src"),'#shared':path.resolve('src/shared')},outfile:out,plugins:[{name:'fixture',setup(build){
 build.onLoad({filter:/bot-run-background-work\.test-fixture\.ts$/},a=>({loader:'ts',contents:fs.readFileSync(a.path,'utf8').replace('return { queuePrompt, handOverPrompt, submitPrompt, acceptPrompt, admitPrompt }','return { dispatch, queuePrompt, handOverPrompt, submitPrompt, acceptPrompt, admitPrompt }').replace("origin: 'client',","origin: typeof from === 'string' ? 'host' : 'client', continuesTurnItemId: typeof from === 'string' ? from : undefined,").replace('...(from ? { from } : {})',"...(typeof from==='object' ? {from} : {})")}))
}}]}).catch(()=>process.exit(1))
