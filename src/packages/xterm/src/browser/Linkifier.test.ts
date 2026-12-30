/**
 * Copyright (c) 2020 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { assert } from 'chai';
import { Emitter } from '../common/Event';
import { IBufferService } from '../common/services/Services';
import { Linkifier } from './Linkifier';
import { MockBufferService } from '../common/TestUtils.test';
import { ILink } from './Types';
import { LinkProviderService } from './services/LinkProviderService';
import jsdom = require('jsdom');

class TestLinkifier2 extends Linkifier {
  public set currentLink(link: any) {
    this._currentLink = link;
  }

  public linkHover(element: HTMLElement, link: ILink, event: MouseEvent): void {
    this._linkHover(element, link, event);
  }

  public linkLeave(element: HTMLElement, link: ILink, event: MouseEvent): void {
    this._linkLeave(element, link, event);
  }
}

describe('Linkifier2', () => {
  let bufferService: IBufferService;
  let linkifier: TestLinkifier2;

  const link: ILink = {
    text: 'foo',
    range: {
      start: {
        x: 5,
        y: 1
      },
      end: {
        x: 7,
        y: 1
      }
    },
    activate: () => { }
  };
  const multiLineLink: ILink = {
    text: 'foo',
    range: {
      start: {
        x: 2,
        y: 1
      },
      end: {
        x: 4,
        y: 2
      }
    },
    activate: () => { }
  };

  beforeEach(() => {
    const dom = new jsdom.JSDOM();
    bufferService = new MockBufferService(100, 10);
    linkifier = new TestLinkifier2(dom.window.document.createElement('div'), null!, null!, bufferService, new LinkProviderService());
    linkifier.currentLink = {
      link,
      state: {
        decorations: {
          underline: true,
          pointerCursor: true
        },
        isHovered: true
      }
    };
  });

  it('onShowLinkUnderline event range is correct', done => {
    linkifier.onShowLinkUnderline(e => {
      assert.equal(link.range.start.x - 1, e.x1);
      assert.equal(link.range.start.y - 1, e.y1);
      assert.equal(link.range.end.x, e.x2);
      assert.equal(link.range.end.y - 1, e.y2);

      done();
    });

    linkifier.linkHover({ classList: { add: () => { } } } as any, link, {} as any);
  });

  it('onHideLinkUnderline event range is correct', done => {
    linkifier.onHideLinkUnderline(e => {
      assert.equal(link.range.start.x - 1, e.x1);
      assert.equal(link.range.start.y - 1, e.y1);
      assert.equal(link.range.end.x, e.x2);
      assert.equal(link.range.end.y - 1, e.y2);

      done();
    });

    linkifier.linkLeave({ classList: { add: () => { } } } as any, link, {} as any);
  });

  it('onShowLinkUnderline event range is correct for wrapped links', done => {
    linkifier.onShowLinkUnderline(e => {
      assert.equal(multiLineLink.range.start.x - 1, e.x1);
      assert.equal(multiLineLink.range.start.y - 1, e.y1);
      assert.equal(multiLineLink.range.end.x, e.x2);
      assert.equal(multiLineLink.range.end.y - 1, e.y2);

      done();
    });

    linkifier.linkHover({ classList: { add: () => { } } } as any, multiLineLink, {} as any);
  });

  it('onHideLinkUnderline event range is correct for wrapped links', done => {
    linkifier.onHideLinkUnderline(e => {
      assert.equal(multiLineLink.range.start.x - 1, e.x1);
      assert.equal(multiLineLink.range.start.y - 1, e.y1);
      assert.equal(multiLineLink.range.end.x, e.x2);
      assert.equal(multiLineLink.range.end.y - 1, e.y2);

      done();
    });

    linkifier.linkLeave({ classList: { add: () => { } } } as any, multiLineLink, {} as any);
  });

  it('should keep links on different wrapped rows that share x ranges', () => {
    const createLink = (startX: number, startY: number, endX: number, endY: number): ILink => ({
      text: 'foo',
      range: { start: { x: startX, y: startY }, end: { x: endX, y: endY } },
      activate: () => { }
    });
    const wrappedLink = createLink(5, 1, 10, 2);
    const secondRowLink = createLink(20, 2, 30, 2);
    const overlappingLink = createLink(8, 2, 12, 2);
    const linkProviderService = new LinkProviderService();
    linkProviderService.registerLinkProvider({ provideLinks: (y, callback) => callback([wrappedLink]) });
    linkProviderService.registerLinkProvider({ provideLinks: (y, callback) => callback([secondRowLink, overlappingLink]) });
    const dom = new jsdom.JSDOM();
    const wrappedLinkifier = new TestLinkifier2(dom.window.document.createElement('div'), null!, null!, bufferService, linkProviderService) as any;
    wrappedLinkifier._isMouseOut = false;

    wrappedLinkifier._askForLink({ x: 1, y: 1 }, false);

    const replies = wrappedLinkifier._activeProviderReplies;
    assert.deepEqual(replies.get(0).map((e: { link: ILink }) => e.link), [wrappedLink]);
    assert.deepEqual(replies.get(1).map((e: { link: ILink }) => e.link), [secondRowLink]);
  });

  function linkRange(startX: number, startY: number, endX: number, endY: number): ILink {
    return {
      text: 'foo',
      range: { start: { x: startX, y: startY }, end: { x: endX, y: endY } },
      activate: () => { }
    };
  }

  function keptLinks(y: number, providerLinks: ILink[][]): ILink[][] {
    const linkProviderService = new LinkProviderService();
    for (const links of providerLinks) {
      linkProviderService.registerLinkProvider({
        provideLinks: (_line, callback) => callback(links)
      });
    }
    const dom = new jsdom.JSDOM();
    const wrappedLinkifier = new TestLinkifier2(dom.window.document.createElement('div'), null!, null!, bufferService, linkProviderService) as any;
    wrappedLinkifier._isMouseOut = false;
    wrappedLinkifier._askForLink({ x: 1, y }, false);
    const replies = wrappedLinkifier._activeProviderReplies;
    return providerLinks.map((_, i) => (replies.get(i) ?? []).map((e: { link: ILink }) => e.link));
  }

  it('should keep adjacent links and drop links that share a cell', () => {
    const first = linkRange(1, 1, 5, 1);
    const adjacent = linkRange(6, 1, 10, 1);
    const overlap = linkRange(10, 1, 12, 1);
    assert.deepEqual(keptLinks(1, [[first], [adjacent, overlap]]), [[first], [adjacent]]);
  });

  it('should keep a link adjacent across a wrap and drop one that shares the end cell', () => {
    const wrapped = linkRange(5, 1, 10, 2);
    const adjacent = linkRange(11, 2, 20, 2);
    const sharingEnd = linkRange(10, 2, 15, 2);
    assert.deepEqual(keptLinks(1, [[wrapped], [adjacent, sharingEnd]]), [[wrapped], [adjacent]]);
  });

  it('should keep a link that only overlaps a link which was dropped', () => {
    const kept = linkRange(10, 1, 20, 1);
    const dropped = linkRange(5, 1, 15, 1);
    const onlyOverlapsDropped = linkRange(5, 1, 8, 1);
    assert.deepEqual(keptLinks(1, [[kept], [dropped, onlyOverlapsDropped]]), [[kept], [onlyOverlapsDropped]]);
  });

  it('should keep a non-overlapping link beside a link spanning many wrapped rows', () => {
    const longLink = linkRange(1, 1, 5, 1000);
    const beside = linkRange(6, 1000, 10, 1000);
    const overlap = linkRange(3, 1000, 8, 1000);
    assert.deepEqual(keptLinks(1, [[longLink], [beside, overlap]]), [[longLink], [beside]]);
  });

  // Orca: wrapped links must clear when any of their rows redraws, not only when every row does.
  function createInteractiveLinkifier(getLinks: () => ILink[] | undefined) {
    const dom = new jsdom.JSDOM();
    const element = dom.window.document.createElement('div');
    element.classList.add('xterm');
    const onRenderedViewportChange = new Emitter<{ start: number, end: number }>();
    const mouseCoordsService = { getCoords: () => [3, 2] as [number, number] };
    const renderService = { onRenderedViewportChange: onRenderedViewportChange.event };
    const linkProviderService = new LinkProviderService();
    linkProviderService.registerLinkProvider({ provideLinks: (_y, callback) => callback(getLinks()) });
    const linkifier = new Linkifier(element, mouseCoordsService as any, renderService as any, bufferService, linkProviderService);
    const dispatch = (type: 'mousemove' | 'mousedown' | 'mouseup'): void => {
      element.dispatchEvent(new dom.window.MouseEvent(type));
    };
    return { dispatch, linkifier, onRenderedViewportChange };
  }

  it('should clear a hovered wrapped link when only one of its rows redraws', () => {
    const left: string[] = [];
    const activated: string[] = [];
    const wrapped: ILink = {
      text: 'foo',
      range: { start: { x: 2, y: 1 }, end: { x: 4, y: 2 } },
      leave: (_e, text) => left.push(text),
      activate: (_e, text) => activated.push(text)
    };
    let provided: ILink[] | undefined = [wrapped];
    const { dispatch, linkifier, onRenderedViewportChange } = createInteractiveLinkifier(() => provided);

    dispatch('mousemove');
    assert.equal(linkifier.currentLink?.link.text, 'foo');

    provided = undefined;
    onRenderedViewportChange.fire({ start: 1, end: 1 });

    assert.deepEqual(left, ['foo']);
    assert.equal(linkifier.currentLink, undefined);
    dispatch('mousedown');
    dispatch('mouseup');
    assert.deepEqual(activated, []);
  });

  it('should re-evaluate a hovered wrapped link on partial redraw and ignore unrelated redraws', () => {
    const left: string[] = [];
    const activated: string[] = [];
    const wrapped: ILink = {
      text: 'foo',
      range: { start: { x: 2, y: 1 }, end: { x: 4, y: 2 } },
      leave: (_e, text) => left.push(text),
      activate: (_e, text) => activated.push(text)
    };
    const replacement: ILink = {
      text: 'bar',
      range: { start: { x: 2, y: 2 }, end: { x: 4, y: 2 } },
      leave: (_e, text) => left.push(text),
      activate: (_e, text) => activated.push(text)
    };
    let provided: ILink[] | undefined = [wrapped];
    const { dispatch, linkifier, onRenderedViewportChange } = createInteractiveLinkifier(() => provided);

    dispatch('mousemove');
    assert.equal(linkifier.currentLink?.link.text, 'foo');

    provided = [replacement];
    onRenderedViewportChange.fire({ start: 3, end: 3 });
    assert.deepEqual(left, []);
    assert.equal(linkifier.currentLink?.link.text, 'foo');

    onRenderedViewportChange.fire({ start: 1, end: 1 });
    assert.deepEqual(left, ['foo']);
    assert.equal(linkifier.currentLink?.link.text, 'bar');

    onRenderedViewportChange.fire({ start: 3, end: 3 });
    assert.equal(linkifier.currentLink?.link.text, 'bar');

    dispatch('mousedown');
    dispatch('mouseup');
    assert.deepEqual(activated, ['bar']);
  });
});
