export const GRAB_PICK_CONTROL_SCRIPT = `  function pickControl(element, payload, contextMenu, additive) {
    var original = new WeakRef(element);
    var initialDoc = pickerFrameDom.ownerDocument(element);
    var originalDocument = initialDoc ? new WeakRef(initialDoc) : null;
    var response = { payload: payload, contextMenu: contextMenu, additive: Boolean(additive) };
    var hidden = null;
    function isOriginalPresent(target) {
      var owner = originalDocument ? originalDocument.deref() : null;
      return Boolean(
        target &&
        owner &&
        pickerFrameDom.isConnected(target) &&
        pickerFrameDom.ownerDocument(target) === owner &&
        pickerFrameDom.framesTo(owner, document)
      );
    }
    function snapshot() {
      var target = original.deref();
      if (!isOriginalPresent(target)) return false;
      var rect = pickerFrameDom.rect(target, document);
      return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewportWidth: window.innerWidth } : false;
    }
    return function(action, id) {
      if (action === 'payload') { var result = response; response = null; return result; }
      if (action === 'present') {
        return isOriginalPresent(original.deref());
      }
      if (action === 'snapshot') return snapshot();
      if (action === 'hide') {
        var rect = snapshot();
        if (!rect || hidden) return false;
        var nodes = [host].concat(Array.from(document.querySelectorAll('[data-orca-browser-annotation-overlay]')));
        hidden = { id: id, nodes: nodes.map(function(node) { return { node: node, display: node.style.display }; }) };
        hidden.nodes.forEach(function(item) { item.node.style.display = 'none'; });
        return rect;
      }
      if (action === 'restore' && hidden && hidden.id === id) {
        hidden.nodes.forEach(function(item) { item.node.style.display = item.display; });
        hidden = null;
        return true;
      }
      return false;
    };
  }`
