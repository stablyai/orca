import React from "react";

interface NodeSpec {
  id: string;
  basePath?: string;
}

interface ChildListProps {
  childList: unknown;
  buildChild: (id: string, basePath?: string) => React.ReactNode;
  wrapChild?: (child: React.ReactNode, key: string) => React.ReactNode;
}

/**
 * Renders a collection of dynamic child nodes within an A2UI layout.
 * Maps both structured node references and raw component IDs to React nodes.
 */
export const ChildList: React.FC<ChildListProps> = ({
  childList,
  buildChild,
  wrapChild,
}) => {
  if (!Array.isArray(childList)) {
    return null;
  }

  return (
    <>
      {childList.map((nodeItem: unknown) => {
        if (nodeItem && typeof nodeItem === "object" && "id" in nodeItem) {
          const spec = nodeItem as NodeSpec;
          // Sibling identity, not array position: a moved child keeps its subtree (and focus).
          // The base path disambiguates repeated templates rendering the same id.
          const key = `slot-${spec.id}@${spec.basePath ?? ""}`;
          const child = buildChild(spec.id, spec.basePath);
          return wrapChild ? (
            wrapChild(child, key)
          ) : (
            <React.Fragment key={key}>{child}</React.Fragment>
          );
        }

        if (typeof nodeItem === "string") {
          const key = `ref-${nodeItem}`;
          const child = buildChild(nodeItem);
          return wrapChild ? (
            wrapChild(child, key)
          ) : (
            <React.Fragment key={key}>{child}</React.Fragment>
          );
        }

        return null;
      })}
    </>
  );
};
