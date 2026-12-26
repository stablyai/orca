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
      {childList.map((nodeItem: unknown, index: number) => {
        if (nodeItem && typeof nodeItem === "object" && "id" in nodeItem) {
          const spec = nodeItem as NodeSpec;
          const key = `slot-${spec.id}-${index}`;
          const child = buildChild(spec.id, spec.basePath);
          return wrapChild ? (
            wrapChild(child, key)
          ) : (
            <React.Fragment key={key}>{child}</React.Fragment>
          );
        }

        if (typeof nodeItem === "string") {
          const key = `ref-${nodeItem}-${index}`;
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
