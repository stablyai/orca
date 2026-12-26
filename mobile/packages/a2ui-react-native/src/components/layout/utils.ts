import type { ViewStyle } from "react-native";

export const mapJustify = (j?: string): ViewStyle["justifyContent"] => {
  switch (j) {
    case "center":
      return "center";
    case "end":
      return "flex-end";
    case "spaceAround":
      return "space-around";
    case "spaceBetween":
      return "space-between";
    case "spaceEvenly":
      return "space-evenly";
    case "start":
      return "flex-start";
    default:
      return "flex-start";
  }
};

export const mapAlign = (a?: string): ViewStyle["alignItems"] => {
  switch (a) {
    case "start":
      return "flex-start";
    case "center":
      return "center";
    case "end":
      return "flex-end";
    case "stretch":
      return "stretch";
    default:
      return "stretch";
  }
};

export const flexStyle = (props: {
  justify?: string;
  align?: string;
  weight?: number;
}): ViewStyle => {
  const style: ViewStyle = {
    justifyContent: mapJustify(props.justify),
    alignItems: mapAlign(props.align),
    ...(typeof props.weight === "number" && props.weight > 0
      ? { flex: props.weight }
      : {}),
  };
  return style;
};
