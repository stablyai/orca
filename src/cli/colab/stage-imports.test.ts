import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { stageImports } from './stage-imports'

it('switches conflicting bare imports in one kernel while preserving shared state and qualified imports', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-imports-')))
  try {
    for (const [stage, value] of [
      ['train', 11],
      ['eval', 22]
    ] as const) {
      await mkdir(path.join(root, stage, 'localpkg'), { recursive: true })
      await writeFile(path.join(root, stage, '__init__.py'), '')
      await writeFile(path.join(root, stage, 'utils.py'), `def value(): return ${value}\n`)
      await writeFile(path.join(root, stage, 'localpkg', '__init__.py'), '')
      await writeFile(
        path.join(root, stage, 'localpkg', 'part.py'),
        `def value(): return ${value}\n`
      )
      await mkdir(path.join(root, stage, 'namespacepkg'))
      await writeFile(
        path.join(root, stage, 'namespacepkg', 'part.py'),
        `def value(): return ${value}\n`
      )
    }
    await writeFile(path.join(root, 'train', 'shared.py'), 'calls = 0\n')
    await mkdir(path.join(root, 'namespacepkg'))
    await writeFile(path.join(root, 'namespacepkg', 'state.py'), 'calls = 0\n')
    await writeFile(path.join(root, 'namespacepkg', 'shadowed.py'), 'value = 33\n')
    await writeFile(path.join(root, 'eval', 'namespacepkg', 'shadowed.py'), 'value = 44\n')
    await writeFile(path.join(root, 'train', 'namespacepkg', 'only_train.py'), 'calls = 0\n')
    const stages = [
      stageImports(path.join(root, 'train')),
      `import os, utils, shared, localpkg.part
import namespacepkg.part, namespacepkg.state, namespacepkg.shadowed, namespacepkg.only_train
from train import utils as qualified_training
from train.namespacepkg import part as qualified_namespace
shared.calls += 1
namespacepkg.state.calls += 1
namespacepkg.only_train.calls += 1
namespacepkg.epoch = 3
training_namespace = namespacepkg.part
namespace_state = namespacepkg.state
training_utils = utils
model = {'trained': utils.value(), 'package': localpkg.part.value(), 'pid': os.getpid()}
`,
      stageImports(path.join(root, 'eval')),
      `import json, os, utils, shared, localpkg.part
from train import utils as still_training
from train.namespacepkg import part as still_namespace
from namespacepkg import part, state, shadowed, only_train
print(json.dumps({
    'training': model['trained'],
    'evaluation': utils.value(),
    'trainingReference': training_utils.value(),
    'trainingPackage': model['package'],
    'evaluationPackage': localpkg.part.value(),
    'sharedCalls': shared.calls,
    'qualifiedPreserved': qualified_training is still_training,
    'namespaceTraining': training_namespace.value(),
    'namespaceEvaluation': part.value(),
    'namespaceSharedState': state.calls,
    'namespaceSharedPreserved': namespace_state is state,
    'namespaceRootState': namespacepkg.epoch,
    'namespaceQualifiedPreserved': qualified_namespace is still_namespace,
    'namespaceNewShadow': shadowed.value,
    'namespaceUnambiguousState': only_train.calls,
    'sameProcess': model['pid'] == os.getpid()
}))
`
    ]
    const program = `import json, sys
sys.path.insert(0, ${JSON.stringify(root)})
for source in json.loads(sys.argv[1]):
    exec(source, globals())
`
    const { stdout } = await promisify(execFile)(
      process.platform === 'win32' ? 'python' : 'python3',
      ['-c', program, JSON.stringify(stages)]
    )
    expect(JSON.parse(stdout)).toEqual({
      training: 11,
      evaluation: 22,
      trainingReference: 11,
      trainingPackage: 11,
      evaluationPackage: 22,
      sharedCalls: 1,
      qualifiedPreserved: true,
      namespaceTraining: 11,
      namespaceEvaluation: 22,
      namespaceSharedState: 1,
      namespaceSharedPreserved: true,
      namespaceRootState: 3,
      namespaceQualifiedPreserved: true,
      namespaceNewShadow: 44,
      namespaceUnambiguousState: 1,
      sameProcess: true
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
