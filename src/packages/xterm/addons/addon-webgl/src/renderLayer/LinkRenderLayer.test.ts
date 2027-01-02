/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { assert } from 'chai';
import { MockCoreBrowserService, MockThemeService } from 'browser/TestUtils.test';
import { IRenderDimensions } from 'browser/renderer/shared/Types';
import { ILinkifierEvent } from 'browser/Types';
import { Emitter } from 'common/Event';
import { MockOptionsService } from 'common/TestUtils.test';
import { LinkRenderLayer } from './LinkRenderLayer';
import jsdom = require('jsdom');

// 2805 / 2 rounds to 1403, so the device and CSS aspect ratios differ.
const oddRetinaDimensions: IRenderDimensions = {
  css: {
    canvas: { width: 1403, height: 1185 },
    cell: { width: 8.5, height: 17 }
  },
  device: {
    canvas: { width: 2805, height: 2370 },
    cell: { width: 17, height: 34 },
    char: { width: 17, height: 34, left: 0, top: 0 }
  }
};

const link: ILinkifierEvent = { x1: 4, y1: 10, x2: 20, y2: 10, cols: 165, fg: undefined };

function createLayer() {
  const document: any = new jsdom.JSDOM('').window.document;
  const canvas = document.createElement('canvas');
  canvas.getContext = () => ({ canvas, setTransform() {}, clearRect() {}, fillRect() {} });
  const container = document.createElement('div');
  const coreBrowserService = new MockCoreBrowserService();
  Object.defineProperty(coreBrowserService, 'mainDocument', { value: { createElement: () => canvas } });
  const onShow = new Emitter<ILinkifierEvent>();
  const onHide = new Emitter<ILinkifierEvent>();
  const linkifier: any = { onShowLinkUnderline: onShow.event, onHideLinkUnderline: onHide.event };
  const terminal: any = {};
  const layer = new LinkRenderLayer(container, 2, terminal, linkifier, coreBrowserService, new MockOptionsService(), new MockThemeService());
  const assertReleased = (): void => {
    assert.deepStrictEqual([canvas.width, canvas.height], [0, 0]);
    assert.strictEqual(container.childElementCount, 0);
  };
  return { layer, canvas, container, terminal, onShow, onHide, assertReleased };
}

describe('LinkRenderLayer', () => {
  it('holds no backing while idle at an odd Retina size', () => {
    const { layer, terminal, assertReleased } = createLayer();
    assertReleased();
    layer.resize(terminal, oddRetinaDimensions);
    assertReleased();
  });

  // A 0x0 canvas left in the screen makes the replay frame's drawImage throw.
  it('releases and detaches the hovered strip on hide, reset, resize and dispose', () => {
    const { layer, canvas, container, terminal, onShow, onHide, assertReleased } = createLayer();
    layer.resize(terminal, oddRetinaDimensions);
    for (const release of [
      () => onHide.fire(link),
      () => layer.reset(terminal),
      () => layer.resize(terminal, oddRetinaDimensions),
      () => layer.dispose()
    ]) {
      onShow.fire(link);
      assert.deepStrictEqual([canvas.width, canvas.height], [2805, 34]);
      assert.strictEqual(container.childElementCount, 1);
      release();
      assertReleased();
    }
  });
});
