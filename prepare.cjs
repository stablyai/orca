const fs=require('fs')
const file='out/main/index.js'
fs.copyFileSync('seal.cjs','out/main/seal.cjs')
fs.writeFileSync(file,"require('./seal.cjs');\n"+fs.readFileSync(file,'utf8'))
