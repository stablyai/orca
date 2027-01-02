const W=process.argv[2],out=process.argv[3],es=require('module').createRequire(W+'/package.json')('esbuild')
es.buildSync({entryPoints:[W+'/src/main/daemon/launch/bun-daemon-run-record.ts'],bundle:true,platform:'node',format:'cjs',tsconfig:W+'/config/tsconfig.node.json',external:['electron','node-pty','*.node'],outfile:out,logLevel:'error'})
