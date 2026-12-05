import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { parseIpynb } from '../document/ipynb-parse'
import { IpynbCellOutputs } from './IpynbCellOutputs'

const [cell] = parseIpynb(
  JSON.stringify({
    cells: [
      {
        cell_type: 'code',
        id: 'train',
        metadata: {},
        execution_count: 3,
        source: ['train()'],
        outputs: [
          {
            output_type: 'stream',
            name: 'stdout',
            text: ['epoch 1 loss=0.412\n', 'epoch 2 loss=0.287\n']
          },
          { output_type: 'display_data', metadata: {}, data: { 'image/png': 'iVBORw0KGgo=' } }
        ]
      }
    ]
  })
).cells

/** A saved output past the notebook's draw budget, drawn as its notice. */
export const hiddenOutput = defineFixture({
  width: 640,
  render: () => (
    <div className="bg-editor-surface p-2">
      <IpynbCellOutputs cell={cell} hiddenOutputs={new Set([cell.outputs[1]])} />
    </div>
  )
})
